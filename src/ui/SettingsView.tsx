import { useMemo, useState } from "react";
import { shownPath } from "../shownPath.ts";
import { SETTING_SCOPE, SETTINGS, type SettingKey, type SettingValues } from "../settings.ts";
import { theme } from "../theme.ts";
import { Clickable } from "./Clickable.tsx";
import { inputColors, truncate, useBarRows } from "./display.ts";
import { glyphs } from "./glyphs.ts";
import { windowStart } from "./matchList.tsx";
import {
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
} from "./settingsRows.ts";
import { useKeys } from "./useKeys.ts";

/** What the settings screen reads and changes: the manager's side of it. */
export interface SettingsAccess {
  /** The config file, for the title. */
  path: string;
  /** The settings the file holds now; throws a ConfigError for a file honk can't use. */
  read: () => SettingValues;
  /** The settings in use: a setting that waits for a start keeps its old value here. */
  inUse: () => SettingValues;
  /** Saves and applies one setting (undefined: back to the default). Returns why not. */
  save: <K extends SettingKey>(key: K, value: SettingValues[K] | undefined) => string | undefined;
  /** The settings a command-line flag sets for this run. */
  flagged: readonly SettingKey[];
}

interface SettingsViewProps {
  access: SettingsAccess;
  context: SettingsContext;
  /** The rows the view has, for the list's window. */
  height: number;
  width: number;
  /** False while the omnibox is open over it: then it takes no keys. */
  focused: boolean;
  onClose: () => void;
  /** Enter on "theme": the theme picker, with each theme shown as you move to it. */
  onPickTheme: () => void;
}

/** The widest setting name, "pasteConfirmLines", and two spaces. */
const NAME_COLUMN = Math.max(...Object.keys(SETTINGS).map((k) => k.length)) + 2;
/** The rows around the list, besides the chat header and the status bar: the filter, a blank row, and the rule, help, message, keys and blank row under the list. */
const CHROME_ROWS = 8;

const description = (key: SettingKey) => (SETTINGS[key].schema().description as string | undefined) ?? "";

/**
 * The settings screen: every setting of the config file, in sections, with its value and
 * help. Typing filters; Left and Right change a value, Enter edits one you type, Ctrl+R
 * puts it back to its default. Each change is saved to the config file and applied at
 * once, as /reload would. It takes the chat pane's place.
 *
 *   Look
 *   >* theme             Nord
 *      density           auto
 */
export function SettingsView({ access, context, height, width, focused, onClose, onPickTheme }: SettingsViewProps) {
  const bar = useBarRows();
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<SettingKey | undefined>(undefined);
  /** A field open for the selected setting, with its text. */
  const [editing, setEditing] = useState<string | undefined>(undefined);
  /** What the last change said: an error, or where the change goes. */
  const [message, setMessage] = useState<{ text: string } | undefined>(undefined);
  /** Bumped after each save, so the values are read again. */
  const [version, setVersion] = useState(0);

  const loaded = useMemo((): { file: SettingValues; error?: undefined } | { file?: undefined; error: string } => {
    try {
      return { file: access.read() };
    } catch (err) {
      return { error: (err as Error).message };
    }
    // `focused` too: the theme picker, over this screen, saves a theme.
  }, [access, version, focused]);
  const inUse = useMemo(() => access.inUse(), [access, version, focused]);

  const lines = useMemo(() => settingsLines(query, description), [query]);
  const keys = lines.flatMap((l) => (l.kind === "setting" ? [l.key] : []));
  const current = selected && keys.includes(selected) ? selected : keys[0];

  const save = <K extends SettingKey>(key: K, value: SettingValues[K] | undefined) => {
    // The header names the file: the error starts at the key, '"bell" must be ...'.
    const error = access.save(key, value)?.replace(/^.*?: (?=")/, "");
    setVersion((v) => v + 1);
    setMessage(error ? { text: error } : undefined);
    return error === undefined;
  };
  const step = (dir: 1 | -1) => {
    if (!current || !loaded.file) return;
    const next = stepValue(current, valueInEffect(current, loaded.file[current]), dir, context);
    if (next) save(current, next.value as never);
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
      setMessage({ text: `"${current}" must be ${parsed.error}` });
      return;
    }
    if (save(current, parsed.value as never)) setEditing(undefined);
  };

  // The header and the status bar are the same size: see useBarRows.
  const listRows = Math.max(3, height - 2 * bar.height - CHROME_ROWS);
  useKeys((key) => {
    if (!focused) return false;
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
        if (current === "theme") onPickTheme();
        else if (isTyped(current)) {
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

  // The list's lines, in a window that keeps the selected setting in view.
  const at = lines.findIndex((l) => l.kind === "setting" && l.key === current);
  const first = windowStart(Math.max(0, at), lines.length, listRows);
  const visible = lines.slice(first, first + listRows);
  const valueWidth = Math.max(10, width - NAME_COLUMN - 6);

  const help = current ? description(current) : "";
  const note =
    current && loaded.file
      ? rowNote(current, loaded.file, inUse, access.flagged, SETTING_SCOPE[current] === "start")
      : undefined;
  const keysHint = editing !== undefined ? "Enter: save   Esc: cancel" : "Left/Right: change   Enter: edit   Ctrl+R: default   Esc: close";

  return (
    <box flexDirection="column" flexGrow={1} height="100%" backgroundColor={theme.bgBase}>
      <box {...bar} paddingLeft={2} paddingRight={2} flexDirection="row" justifyContent="space-between">
        <text fg={theme.accent} flexShrink={0}>
          <strong>Settings</strong>
        </text>
        <text fg={theme.fgMuted} flexShrink={1} marginLeft={2} wrapMode="none">
          {shownPath(access.path)}
        </text>
      </box>

      <box height={1} paddingLeft={2} paddingRight={2} backgroundColor={theme.bgInput} flexDirection="row">
        {editing !== undefined && current ? (
          <>
            <text fg={theme.accent}>
              <strong>{`${current} ${glyphs.prompt} `}</strong>
            </text>
            {/* Its own key: one <input> reused for the filter would pass this text to setQuery. */}
            <input
              key={`edit-${current}`}
              flexGrow={1}
              focused={focused}
              value={editing}
              placeholder={typedHint(current)}
              {...inputColors()}
              onInput={setEditing}
            />
          </>
        ) : (
          <>
            <text fg={theme.accent}>
              <strong>{`${glyphs.prompt} `}</strong>
            </text>
            <input
              key="filter"
              flexGrow={1}
              focused={focused}
              value={query}
              placeholder={`Search settings${glyphs.ellipsis}`}
              {...inputColors()}
              onInput={setQuery}
            />
          </>
        )}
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
            return (
              <Clickable
                key={key}
                height={1}
                flexDirection="row"
                backgroundColor={isSel ? theme.bgOverlaySel : theme.bgBase}
                hoverColor={isSel ? undefined : theme.bgRowHover}
                onMouseDown={() => {
                  // An open field belongs to its setting: a click on another closes it.
                  if (key !== current) setEditing(undefined);
                  setSelected(key);
                  setMessage(undefined);
                }}
              >
                {() => (
                  <text wrapMode="none">
                    <span fg={isSel ? theme.accent : theme.bgBase}>{isSel ? glyphs.selectedRow : " "}</span>
                    <span fg={theme.accent}>{set ? "*" : " "}</span>
                    <span fg={isSel ? theme.fgBright : theme.fgPrimary}>{` ${key.padEnd(NAME_COLUMN)}`}</span>
                    <span fg={set ? theme.fgBright : theme.fgMuted}>{truncate(shownValue(key, value, context), valueWidth)}</span>
                  </text>
                )}
              </Clickable>
            );
          })
        )}
      </box>

      <box flexDirection="column" paddingLeft={2} paddingRight={2} paddingBottom={1}>
        <text fg={theme.fgMuted}>{glyphs.rule.repeat(Math.max(0, width - 4))}</text>
        {/* An error takes the help's two rows: it is what you need to read now. */}
        <box height={2} overflow="hidden">
          <text fg={message ? theme.red : theme.fgPrimary}>{message?.text ?? help}</text>
        </box>
        <text fg={theme.yellow} height={1}>
          {note ?? (current && loaded.file?.[current] !== undefined ? `* set in your config file; Ctrl+R puts back the default` : "")}
        </text>
        <text fg={theme.fgMuted} wrapMode="none">
          {keysHint}
        </text>
      </box>
    </box>
  );
}
