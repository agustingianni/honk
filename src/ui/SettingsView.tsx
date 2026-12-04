import { useMemo, useState } from "react";
import type { IrcManager } from "../irc/manager.ts";
import { SETTINGS, type SettingKey, type SettingValues } from "../settings.ts";
import { theme } from "../theme.ts";
import { Clickable } from "./Clickable.tsx";
import { inputColors, truncate, useBarRows } from "./display.ts";
import { glyphs } from "./glyphs.ts";
import { highlightRuns, rowLabelColor, rowLook, windowStart } from "./matchList.tsx";
import {
  choiceList,
  isCheckbox,
  settingTitle,
  isTyped,
  parseTyped,
  rowNote,
  settingsLines,
  shownValue,
  stepValue,
  typedHint,
  typedText,
  valueInEffect,
  type SettingsContext,
  type SettingsLine,
} from "./settingsRows.ts";
import { useKeys } from "./useKeys.ts";

/** The manager's side of the settings screen. */
export type SettingsAccess = Pick<IrcManager, "settingsInFile" | "settingsInUse" | "saveSetting" | "configFileShown" | "flaggedSettings">;

interface SettingsViewProps {
  manager: SettingsAccess;
  context: SettingsContext;
  /** The rows the view has, for the list's window. */
  height: number;
  width: number;
  /** False while the omnibox is open over it: then it takes no keys. */
  focused: boolean;
  onClose: () => void;
  /** Enter, Left or Right on "theme": the theme picker, with each theme shown as you move to it. */
  onPickTheme: () => void;
}

/** The widest title, "Paste confirm lines", and two spaces. */
const TITLE_COLUMN = Math.max(...(Object.keys(SETTINGS) as SettingKey[]).map((k) => settingTitle(k).length)) + 2;
/** Where an open list of choices starts, under the title. */
const CHOICE_INDENT = 5;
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
export function SettingsView({ manager, context, height, width, focused, onClose, onPickTheme }: SettingsViewProps) {
  const bar = useBarRows();
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<SettingKey | undefined>(undefined);
  /** A field open for the selected setting, with its text. */
  const [editing, setEditing] = useState<string | undefined>(undefined);
  /** The list of choices open under the selected setting: the row the cursor is on. */
  const [opened, setOpened] = useState<{ key: SettingKey; at: number } | undefined>(undefined);
  /** Why the last change was not saved. */
  const [message, setMessage] = useState<string | undefined>(undefined);
  /** Bumped after each save, so the values are read again. */
  const [version, setVersion] = useState(0);

  const loaded = useMemo((): { file: SettingValues; error?: undefined } | { file?: undefined; error: string } => {
    try {
      return { file: manager.settingsInFile() };
    } catch (err) {
      return { error: (err as Error).message };
    }
    // `focused` too: the theme picker, over this screen, saves a theme.
  }, [manager, version, focused]);
  const inUse = useMemo(() => manager.settingsInUse(), [manager, version, focused]);

  const flagged = useMemo(() => manager.flaggedSettings(), [manager]);
  const lines = useMemo(() => settingsLines(query, description), [query]);
  const keys = lines.flatMap((l) => (l.kind === "setting" ? [l.key] : []));
  const current = selected && keys.includes(selected) ? selected : keys[0];
  // The list belongs to the setting it opened for: a paste into the filter can change the
  // selected setting under it.
  const choices = current && opened?.key === current ? choiceList(current, context) : undefined;
  const choosing = choices && opened ? Math.min(opened.at, choices.length - 1) : undefined;
  const setChoosing = (at: number | undefined) => setOpened(at === undefined || !current ? undefined : { key: current, at });
  /** Saves a choice from the list and closes it. The value in use with no key in the file stays out of the file. */
  const choose = (value: unknown) => {
    if (!current || !loaded.file) return;
    const unchanged = loaded.file[current] === undefined && Bun.deepEquals(value, valueInEffect(current, undefined));
    if (unchanged || save(current, value as never)) setChoosing(undefined);
  };

  const save = <K extends SettingKey>(key: K, value: SettingValues[K] | undefined) => {
    // The header names the file: the error starts at the key, '"bell" must be ...'.
    const error = manager.saveSetting(key, value)?.replace(/^.*?: (?=")/, "");
    setVersion((v) => v + 1);
    setMessage(error);
    return error === undefined;
  };
  const step = (dir: 1 | -1) => {
    if (!current || !loaded.file) return;
    // 65 themes are too many to step through and save one by one: the picker shows each.
    if (current === "theme") return onPickTheme();
    const next = stepValue(current, valueInEffect(current, loaded.file[current]), dir);
    if (next) save(current, next.value as never);
  };
  const select = (key: SettingKey) => {
    // An open field or list belongs to its setting: a click on another closes it.
    if (key !== current) {
      setEditing(undefined);
      setChoosing(undefined);
    }
    setSelected(key);
    setMessage(undefined);
  };
  const move = (by: number) => {
    if (keys.length === 0) return;
    const at = current ? keys.indexOf(current) : 0;
    setSelected(keys[Math.max(0, Math.min(keys.length - 1, at + by))]);
    setMessage(undefined);
  };
  const submitEdit = (text: string) => {
    if (!current) return;
    const parsed = parseTyped(current, text);
    if ("error" in parsed) {
      setMessage(`"${current}" must be ${parsed.error}`);
      return;
    }
    if (save(current, parsed.value as never)) setEditing(undefined);
  };

  // The header and the status bar are the same size: see useBarRows.
  const listRows = Math.max(3, height - 2 * bar.height - CHROME_ROWS);
  useKeys((key) => {
    if (!focused) return false;
    if (choices && choosing !== undefined) {
      // The list has every key while it is open; typing would filter the rows under it.
      if (key.name === "up" || key.name === "left") setChoosing(Math.max(0, choosing - 1));
      else if (key.name === "down" || key.name === "right") setChoosing(Math.min(choices.length - 1, choosing + 1));
      else if (key.name === "return") {
        choose(choices[choosing]!.value);
      } else if (key.name === "escape") setChoosing(undefined);
      return true;
    }
    if (editing !== undefined) {
      if (key.name === "escape") {
        setEditing(undefined);
        setMessage(undefined);
        return true;
      }
      if (key.name === "return") {
        submitEdit(editing);
        return true;
      }
      return false;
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
        const list = choiceList(current, context);
        if (list) {
          // The cursor starts on the value in use, as in a dropdown.
          const now = valueInEffect(current, loaded.file[current]);
          setChoosing(Math.max(0, list.findIndex((c) => Bun.deepEquals(c.value, now))));
          setMessage(undefined);
        } else if (isTyped(current)) {
          setEditing(typedText(current, loaded.file[current]));
          setMessage(undefined);
        } else step(1);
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
  const helpWidth = Math.max(10, width - 4);
  // An open list of choices goes under its setting.
  type Row = SettingsLine | { kind: "choice"; index: number };
  const rows = lines.flatMap((l): Row[] =>
    l.kind === "setting" && l.key === current && choices ? [l, ...choices.map((_, index) => ({ kind: "choice" as const, index }))] : [l],
  );
  const at = choices
    ? rows.findIndex((r) => r.kind === "choice" && r.index === choosing)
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
    editing !== undefined && current
      ? { label: `${settingTitle(current)} `, key: `edit-${current}`, value: editing, placeholder: typedHint(current), onInput: setEditing }
      : { label: "", key: "filter", value: query, placeholder: `Search settings${glyphs.ellipsis}`, onInput: setQuery };
  // Each hint is 60 cells at most: an 80-column window with the sidebar has that many.
  const keysHint =
    editing !== undefined
      ? "Enter: save  Esc: cancel"
      : choices
        ? "Up/Down: move  Enter: choose  Esc: back"
        : current && isCheckbox(current)
          ? "Enter or a click: toggle  Ctrl+R: default  Esc: close"
          : current && choiceList(current, context)
            ? "Left/Right: change  Enter: list  Ctrl+R: default  Esc: close"
            : `Left/Right: change  Enter: ${current === "theme" ? "pick" : "edit"}  Ctrl+R: default  Esc: close`;

  return (
    <box flexDirection="column" flexGrow={1} height="100%" backgroundColor={theme.bgBase}>
      <box {...bar} paddingLeft={2} paddingRight={2} flexDirection="row" justifyContent="space-between">
        <text fg={theme.accent} flexShrink={0}>
          <strong>Settings</strong>
        </text>
        <text fg={theme.fgMuted} flexShrink={1} marginLeft={2} wrapMode="none">
          {manager.configFileShown()}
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
          // Not while a list is open: a paste would filter the rows under it.
          focused={focused && !choices}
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
              const choice = choices![line.index]!;
              const onIt = line.index === choosing;
              const inUseNow = Bun.deepEquals(choice.value, valueInEffect(current!, loaded.file![current!]));
              return (
                <Clickable
                  key={`choice-${line.index}`}
                  height={1}
                  flexDirection="row"
                  backgroundColor={onIt ? theme.bgOverlaySel : theme.bgOverlay}
                  hoverColor={onIt ? undefined : theme.bgOverlayHover}
                  onMouseDown={() => {
                    choose(choice.value);
                  }}
                >
                  {(hovered) => (
                    <text wrapMode="none">
                      {/* Under the help: at the value column, a narrow window would cut each choice's help. */}
                      <span>{" ".repeat(CHOICE_INDENT - 1)}</span>
                      <span fg={theme.accent}>{onIt ? glyphs.selectedRow : " "}</span>
                      <span fg={inUseNow ? theme.accent : rowLabelColor(theme, rowLook(onIt, hovered))}>
                        {` ${choice.label.padEnd(CHOICE_LABEL)}`}
                      </span>
                      <span fg={theme.fgMuted}>{truncate(choice.help, Math.max(10, helpWidth - CHOICE_LABEL - 2))}</span>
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
            const checkbox = isCheckbox(key);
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
                      {checkbox ? null : (
                        <span fg={set ? theme.fgBright : theme.fgMuted}>{truncate(shownValue(key, value, context), valueWidth)}</span>
                      )}
                    </text>
                    {checkbox ? (
                      // A click on the box toggles it; a click on the rest of the row only selects it.
                      <Clickable
                        onMouseDown={(event) => {
                          event.stopPropagation();
                          select(key);
                          save(key, !valueInEffect(key, value) as never);
                        }}
                      >
                        <text fg={set ? theme.fgBright : theme.fgMuted}>{valueInEffect(key, value) ? "[x]" : "[ ]"}</text>
                      </Clickable>
                    ) : null}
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
          {current && loaded.file ? (
            <>
              <span fg={theme.accent}>{`"${current}"`}</span>
              <span fg={theme.fgMuted}>
                {loaded.file[current] !== undefined ? " is set in your config file (the *)." : " is not in your config file: the default."}
              </span>
            </>
          ) : (
            ""
          )}
        </text>
        <text fg={theme.yellow} height={1}>
          {note ?? ""}
        </text>
        <text fg={theme.fgMuted} wrapMode="none">
          {keysHint}
        </text>
      </box>
    </box>
  );
}
