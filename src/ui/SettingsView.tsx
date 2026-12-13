import { useMemo, useState } from "react";
import type { SettingsAccess } from "../clientSettings.ts";
import { SETTING_KEYS, SETTINGS, type SettingKey, type SettingValues, valueInEffect } from "../settings.ts";
import { theme } from "../theme.ts";
import { Clickable, LEFT_BUTTON, useGuardedClick } from "./Clickable.tsx";
import { cellWidth, inputColors, truncate, useBarRows } from "./display.ts";
import { clamp } from "./panelWidths.ts";
import { glyphs } from "./glyphs.ts";
import { highlightRuns, MatchLabel, rowLabelColor, rowLook, windowStart } from "./matchList.tsx";
import type { Control } from "../settings.ts";
import {
  choiceList,
  controlOf,
  settingTitle,
  parseTyped,
  rowNote,
  settingsLines,
  shownValue,
  stepValue,
  typedHint,
  typedText,
  type SettingsContext,
  type SettingsLine,
} from "./settingsRows.ts";
import { useKeys } from "./useKeys.ts";

interface SettingsViewProps {
  settings: SettingsAccess;
  context: SettingsContext;
  /** The rows the view has, for the list's window. */
  height: number;
  width: number;
  /** False while the omnibox is open over it: then it takes no keys. */
  focused: boolean;
  onClose: () => void;
  /** Enter, Left or Right on a picker, "theme": the theme picker, with each theme shown as you move to it. */
  onPickTheme: () => void;
}

/**
 * What the screen is doing: browsing the list with the filter, editing one setting's
 * value in a field, or choosing one from its list. A field and a list belong to their
 * setting, and only one can be open.
 */
type Mode =
  | { kind: "browse" }
  | { kind: "edit"; key: SettingKey; text: string }
  | { kind: "choose"; key: SettingKey; at: number };
const BROWSE: Mode = { kind: "browse" };

/** The widest title, "Paste confirm lines", and two spaces. */
const TITLE_COLUMN = Math.max(...SETTING_KEYS.map((k) => settingTitle(k).length)) + 2;
/** The space before an open list of choices, so its marker sits under the title. */
const CHOICE_INDENT = "    ";
/** The rows of the selected setting's help under the list; the longest takes 3 at 80 columns. */
const HELP_ROWS = 3;
/** The widest label in a list of choices, "auto (from TERM)", and two spaces. */
const CHOICE_LABEL = 18;
/** The rows around the list, besides the chat header and the status bar: the filter, a blank row, and the rule, the help, the key, a note, the keys and a blank row under the list. */
const CHROME_ROWS = 7 + HELP_ROWS;

/** Each setting's help, from its schema. */
const DESCRIPTIONS = Object.fromEntries(
  Object.entries(SETTINGS).map(([key, setting]) => [key, (setting.schema().description as string | undefined) ?? ""]),
) as Record<SettingKey, string>;
const description = (key: SettingKey) => DESCRIPTIONS[key];

/** What Left, Right and Enter do in the key hint, for each kind of control. */
const CHANGE_HINTS = {
  checkbox: ["Enter or a click: toggle"],
  list: ["Left/Right: change", "Enter: list"],
  number: ["Left/Right: change", "Enter: edit"],
  text: ["Left/Right: change", "Enter: edit"],
  picker: ["Left/Right: change", "Enter: pick"],
} satisfies Record<Control["kind"], string[]>;

/**
 * The parts of a key hint that fit whole in `room` cells, with two spaces between: a
 * narrow window drops a part rather than cut "Esc: close" to "Esc: cl". The last part,
 * the Esc one, stays first: it is a click target, and on a phone, with no Esc key, the
 * only way out. The others fill the room from the first.
 */
function fitParts(parts: readonly string[], room: number): string[] {
  const last = parts.at(-1);
  if (last === undefined || cellWidth(last) > room) return [];
  const shown: string[] = [];
  let used = cellWidth(last);
  for (const part of parts.slice(0, -1)) {
    used += 2 + cellWidth(part);
    if (used > room) break;
    shown.push(part);
  }
  return [...shown, last];
}

/**
 * The settings screen: every setting of the config file, in sections, with its value and
 * help. Typing filters; Left and Right change a value, Enter edits one you type, Ctrl+R
 * puts it back to its default. Each change is saved to the config file and applied at
 * once, as /reload would. It takes the chat pane's place.
 *
 *   Look
 *   >* Theme                Nord
 *      Density              auto
 */
export function SettingsView({ settings, context, height, width, focused, onClose, onPickTheme }: SettingsViewProps) {
  const bar = useBarRows();
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<SettingKey | undefined>(undefined);
  const [mode, setMode] = useState<Mode>(BROWSE);
  /** Why the last change was not saved. */
  const [message, setMessage] = useState<string | undefined>(undefined);
  /** Bumped after each save, so the values are read again. */
  const [version, setVersion] = useState(0);

  const loaded = useMemo((): { file: SettingValues; error?: undefined } | { file?: undefined; error: string } => {
    try {
      return { file: settings.settingsInFile() };
    } catch (err) {
      return { error: (err as Error).message };
    }
    // `focused` too: the theme picker, over this screen, saves a theme.
  }, [settings, version, focused]);
  const inUse = useMemo(() => settings.settingsInUse(), [settings, version, focused]);

  const flagged = useMemo(() => settings.flaggedSettings(), [settings]);
  const lines = useMemo(() => settingsLines(query, description), [query]);
  const keys = lines.flatMap((l) => (l.kind === "setting" ? [l.key] : []));
  // An open field or list keeps its setting selected, whatever the filter shows.
  const current = mode.kind !== "browse" ? mode.key : selected && keys.includes(selected) ? selected : keys[0];
  // The selected setting's value in use, and its list of choices, when it has one.
  const currentValue = current && loaded.file ? valueInEffect(current, loaded.file[current]) : undefined;
  const currentList = current ? choiceList(current, context) : undefined;
  const choices = (mode.kind === "choose" && currentList) || [];
  /** Saves a choice from the open list and closes it. The value in use is no change: the file stays as it is. */
  const choose = (value: unknown) => {
    if (mode.kind !== "choose") return;
    if (Bun.deepEquals(value, currentValue) || save(mode.key, value as never)) setMode(BROWSE);
  };
  /** Moves the cursor in the open list. An update from the mode, not the render: two keys in one chunk move it twice. */
  const moveInList = (by: 1 | -1) =>
    setMode((m) => (m.kind === "choose" ? { ...m, at: clamp(m.at + by, 0, choices.length - 1) } : m));

  const save = <K extends SettingKey>(key: K, value: SettingValues[K] | undefined) => {
    // The header names the file: the error starts at the key, '"bell" must be ...'.
    const error = settings.saveSetting(key, value)?.replace(/^.*?: (?=")/, "");
    setVersion((v) => v + 1);
    setMessage(error);
    return error === undefined;
  };
  const step = (dir: 1 | -1) => {
    if (!current || !loaded.file) return;
    if (controlOf(current).kind === "picker") return onPickTheme();
    const next = stepValue(current, valueInEffect(current, loaded.file[current]), dir);
    if (next) save(current, next.value as never);
  };
  /** The one place the selection changes. An open field or list belongs to its setting, so another closes it. */
  const select = (key: SettingKey) => {
    if (key !== current) setMode(BROWSE);
    setSelected(key);
    setMessage(undefined);
  };
  const move = (by: number) => {
    const at = current ? keys.indexOf(current) : 0;
    const next = keys[clamp(at + by, 0, keys.length - 1)];
    if (next) select(next);
  };
  const submitEdit = (key: SettingKey, text: string) => {
    const parsed = parseTyped(key, text);
    if ("error" in parsed) {
      setMessage(`"${key}" must be ${parsed.error}`);
      return;
    }
    if (save(key, parsed.value as never)) setMode(BROWSE);
  };

  const cancelEdit = () => {
    setMode(BROWSE);
    setMessage(undefined);
  };
  // A click on the "Esc: ..." hint, for people without an Esc key, such as on a phone:
  // what Esc does.
  const onEscHint = {
    browse: () => (query ? setQuery("") : onClose()),
    edit: cancelEdit,
    choose: () => setMode(BROWSE),
  }[mode.kind];
  const guarded = useGuardedClick();

  // The header and the status bar are the same size: see useBarRows.
  const listRows = Math.max(3, height - 2 * bar.height - CHROME_ROWS);
  useKeys((key) => {
    if (!focused) return false;
    if (mode.kind === "choose") {
      // The list has every key while it is open; typing would filter the rows under it.
      if (key.name === "up" || key.name === "left") moveInList(-1);
      else if (key.name === "down" || key.name === "right") moveInList(1);
      else if (key.name === "return") choose(choices[mode.at]!.value);
      else if (key.name === "escape") setMode(BROWSE);
      return true;
    }
    if (mode.kind === "edit") {
      // Other keys go to the field.
      if (key.name === "escape") cancelEdit();
      else if (key.name === "return") submitEdit(mode.key, mode.text);
      else return false;
      return true;
    }
    switch (key.name) {
      case "escape":
        if (query) setQuery("");
        else onClose();
        return true;
      case "up":
      case "down":
        move(key.name === "up" ? -1 : 1);
        return true;
      case "pageup":
      case "pagedown":
        move((key.name === "pageup" ? -1 : 1) * listRows);
        return true;
      case "left":
      case "right":
        step(key.name === "left" ? -1 : 1);
        return true;
      case "return":
        if (!current || !loaded.file) return true;
        const control = controlOf(current);
        switch (control.kind) {
          case "list":
            // The cursor starts on the value in use, as in a dropdown.
            setMode({ kind: "choose", key: current, at: Math.max(0, control.choices.findIndex((c) => Bun.deepEquals(c.value, currentValue))) });
            setMessage(undefined);
            break;
          case "number":
          case "text":
            setMode({ kind: "edit", key: current, text: typedText(current, loaded.file[current]) });
            setMessage(undefined);
            break;
          case "checkbox":
            step(1);
            break;
          case "picker":
            onPickTheme();
        }
        return true;
    }
    if (key.ctrl && key.name === "r") {
      if (current && loaded.file?.[current] !== undefined) save(current, undefined);
      return true;
    }
    return false;
  });

  // The list's lines, with the open choices under their setting, in a window that keeps
  // the selected setting, or the choice the cursor is on, in view.
  type Row = SettingsLine | { kind: "choice"; index: number };
  const rows = lines.flatMap((l): Row[] =>
    l.kind === "setting" && mode.kind === "choose" && l.key === mode.key ? [l, ...choices.map((_, index) => ({ kind: "choice" as const, index }))] : [l],
  );
  const at = mode.kind === "choose"
    ? rows.findIndex((r) => r.kind === "choice" && r.index === mode.at)
    : rows.findIndex((r) => r.kind === "setting" && r.key === current);
  const first = windowStart(Math.max(0, at), rows.length, listRows);
  const visible = rows.slice(first, first + listRows);
  const valueWidth = Math.max(10, width - TITLE_COLUMN - 6);

  const note =
    current && loaded.file
      ? rowNote(current, loaded.file, inUse, flagged)
      : undefined;
  // The input row: the field for the selected setting while one is open, else the filter.
  const field =
    mode.kind === "edit"
      ? {
          label: `${settingTitle(mode.key)} `,
          key: `edit-${mode.key}`,
          value: mode.text,
          placeholder: typedHint(mode.key),
          // From the mode, not the render: input after Esc in the same chunk must not open the field again.
          onInput: (text: string) => setMode((m) => (m.kind === "edit" ? { ...m, text } : m)),
        }
      : { label: "", key: "filter", value: query, placeholder: `Search settings${glyphs.ellipsis}`, onInput: setQuery };
  const hints = {
    // Esc clears a typed filter first, then closes.
    browse: [...(current ? CHANGE_HINTS[controlOf(current).kind] : []), "Ctrl+R: default", query ? "Esc: clear" : "Esc: close"],
    edit: ["Enter: save", "Esc: cancel"],
    choose: ["Up/Down: move", "Enter: choose", "Esc: back"],
  } satisfies Record<Mode["kind"], string[]>;
  const keysHint = fitParts(hints[mode.kind], width - 4);

  return (
    <box flexDirection="column" flexGrow={1} height="100%" backgroundColor={theme.bgBase}>
      <box {...bar} paddingLeft={2} paddingRight={2} flexDirection="row" justifyContent="space-between">
        <text fg={theme.accent} flexShrink={0}>
          <strong>Settings</strong>
        </text>
        <text fg={theme.fgMuted} flexShrink={1} marginLeft={2} wrapMode="none">
          {settings.configFileShown()}
        </text>
      </box>

      <box height={1} paddingLeft={2} paddingRight={2} backgroundColor={theme.bgInput} flexDirection="row">
        <text fg={theme.accent}>
          <strong>{`${field.label}${glyphs.prompt} `}</strong>
        </text>
        {/* Its own key: one <input> reused for the filter and a field would pass the field's text to setQuery. */}
        <input
          key={field.key}
          flexGrow={1}
          // Only the filter or a field: while a list is open, a paste would filter the rows under it.
          focused={focused && mode.kind !== "choose"}
          value={field.value}
          placeholder={field.placeholder}
          {...inputColors()}
          onInput={field.onInput}
        />
      </box>

      <box flexDirection="column" flexGrow={1} paddingTop={1} overflow="hidden">
        {loaded.error !== undefined ? (
          <box paddingLeft={2} paddingRight={2}>
            <text fg={theme.red}>{`${loaded.error}. Fix the file, then open the settings again.`}</text>
          </box>
        ) : keys.length === 0 ? (
          <box height={1} paddingLeft={2}>
            <text fg={theme.fgMuted}>No setting matches</text>
          </box>
        ) : (
          visible.map((line) => {
            if (line.kind === "choice") {
              const choice = choices[line.index]!;
              const onIt = mode.kind === "choose" && line.index === mode.at;
              const label = choice.label.padEnd(CHOICE_LABEL);
              return (
                <Clickable
                  key={`choice-${line.index}`}
                  height={1}
                  flexDirection="row"
                  backgroundColor={onIt ? theme.bgOverlaySel : theme.bgOverlay}
                  hoverColor={onIt ? undefined : theme.bgOverlayHover}
                  onMouseDown={() => choose(choice.value)}
                >
                  {(hovered) => (
                    <text wrapMode="none">
                      {/* Under the title, not the value: a narrow window would cut each choice's help there. */}
                      <span>{CHOICE_INDENT}</span>
                      <MatchLabel
                        label={label}
                        full={label}
                        color={Bun.deepEquals(choice.value, currentValue) ? theme.accent : undefined}
                        selected={onIt}
                        hovered={hovered}
                      />
                      <span fg={theme.fgMuted}>{truncate(choice.help, Math.max(10, width - 10 - CHOICE_LABEL))}</span>
                    </text>
                  )}
                </Clickable>
              );
            }
            if (line.kind === "group") {
              return (
                <box key={`group-${line.name}`} height={1} paddingLeft={2}>
                  <text fg={theme.fgBright}>
                    <strong>{line.name}</strong>
                  </text>
                </box>
              );
            }
            const { key } = line;
            const isSel = key === current;
            const value = loaded.file![key];
            const set = value !== undefined;
            // A plain on/off setting shows a box, as in VS Code: [x] or [ ].
            const checkbox = controlOf(key).kind === "checkbox";
            const on = checkbox && valueInEffect(key, value) === true;
            return (
              <Clickable
                key={key}
                height={1}
                flexDirection="row"
                backgroundColor={isSel ? theme.bgOverlaySel : theme.bgBase}
                hoverColor={isSel ? undefined : theme.bgRowHover}
                onMouseDown={() => select(key)}
              >
                {(hovered) => (
                  <>
                    <text wrapMode="none">
                      <span fg={theme.accent}>{isSel ? glyphs.selectedRow : " "}</span>
                      <span fg={theme.accent}>{set ? "*" : " "}</span>
                      <span> </span>
                      {/* The letters the query matched in orange, as in the omnibox. */}
                      {highlightRuns(settingTitle(key).padEnd(TITLE_COLUMN), false, line.positions).map((run, i) => (
                        <span key={i} fg={run.hit ? theme.orange : rowLabelColor(theme, rowLook(isSel, hovered))}>
                          {run.hit ? <strong>{run.text}</strong> : run.text}
                        </span>
                      ))}
                      {!checkbox && (
                        <span fg={set ? theme.fgBright : theme.fgMuted}>{truncate(shownValue(key, value, context), valueWidth)}</span>
                      )}
                    </text>
                    {checkbox && (
                      // A click on the box toggles it; a click on the rest of the row only selects it.
                      <Clickable
                        onMouseDown={(event) => {
                          event.stopPropagation();
                          select(key);
                          save(key, !on as never);
                        }}
                      >
                        <text fg={set ? theme.fgBright : theme.fgMuted}>{on ? "[x]" : "[ ]"}</text>
                      </Clickable>
                    )}
                  </>
                )}
              </Clickable>
            );
          })
        )}
      </box>

      <box flexDirection="column" paddingLeft={2} paddingRight={2} paddingBottom={1}>
        <text fg={theme.fgMuted}>{glyphs.rule.repeat(Math.max(0, width - 4))}</text>
        {/* An error takes the help's rows: it is what you need to read now. */}
        <box height={HELP_ROWS} overflow="hidden">
          <text fg={message ? theme.red : theme.fgPrimary}>{message ?? (current ? description(current) : "")}</text>
        </box>
        {/* The key as the file has it, as VS Code's "Copy Setting ID" gives it. */}
        <text wrapMode="none" height={1}>
          {current && loaded.file && (
            <>
              <span fg={theme.accent}>{`"${current}"`}</span>
              <span fg={theme.fgMuted}>
                {loaded.file[current] !== undefined ? " is set in your config file (the *)." : " is not in your config file: the default."}
              </span>
            </>
          )}
        </text>
        <text fg={theme.yellow} height={1}>
          {note ?? ""}
        </text>
        <box flexDirection="row" gap={2} height={1}>
          {keysHint.map((part) =>
            part.startsWith("Esc:") ? (
              <Clickable key={part} hoverColor={theme.bgRowHover} {...guarded(LEFT_BUTTON, part, onEscHint)}>
                <text fg={theme.fgMuted} wrapMode="none">
                  {part}
                </text>
              </Clickable>
            ) : (
              <text key={part} fg={theme.fgMuted} wrapMode="none">
                {part}
              </text>
            ),
          )}
        </box>
      </box>
    </box>
  );
}
