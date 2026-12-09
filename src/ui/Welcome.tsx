// The welcome screen: what honk shows with no servers, at the first start and after
// /close of the last server. It takes the whole window, in the style of an NFO file:
// a shaded block logo, then a frame with your nick and a list of places to chat.
//
//   ┌──────────[ honk v0.2.0 ]──────────┐
//   │   nick ........... goose          │
//   │ > Libera.Chat .... open source... │
//   └──[ ↑/↓ ]──[ enter ]──[ ^C ]───────┘
//
// Enter on a network runs "/connect <host> <nick>", as if typed. The welcome screen
// does not connect by itself: App runs the line, then opens the channel list once the
// server logs in, unless the line named a channel to join.

import { useKeyboard, usePaste } from "@opentui/react";
import { useState } from "react";
import { parseConnectArgs } from "../connectTarget.ts";
import { keyName } from "../keys.ts";
import { theme } from "../theme.ts";
import type { ChatMessage } from "../types.ts";
import { mix } from "../themes/scheme.ts";
import { VERSION } from "../version.ts";
import { cellWidth, inputColors, truncate, wrappedRows } from "./display.ts";
import { glyphs } from "./glyphs.ts";
import { clamp } from "./panelWidths.ts";

/**
 * The rows of the list. A network row has its host: each one connects with one Enter,
 * so list only networks honk was tested on, with TLS on port 6697 and no other setting.
 */
const ROWS: readonly { label: string; about: string; host?: string }[] = [
  { label: "Libera.Chat", about: "open source projects", host: "irc.libera.chat" },
  { label: "OFTC", about: "Debian, Tor, and others", host: "irc.oftc.net" },
  { label: "another server", about: "type a host" },
  { label: "try the demo", about: "made-up people, no network" },
];
const OTHER = 2;
const DEMO = 3;

/** The letters of the logo, 4 pixels wide and 6 high. Each pixel draws 2 cells wide. */
const LOGO_LETTERS: Record<string, readonly string[]> = {
  h: ["X...", "X...", "XXX.", "X..X", "X..X", "X..X"],
  o: ["....", "....", ".XX.", "X..X", "X..X", ".XX."],
  n: ["....", "....", "XXX.", "X..X", "X..X", "X..X"],
  k: ["X...", "X..X", "X.X.", "XX..", "X.X.", "X..X"],
};

/**
 * The rows of the "honk" logo: each pixel is 2 cells of that row's shade, with 2
 * cells between letters. 38 cells wide, as many rows as `shades` has characters.
 */
export function logoLines(shades: string): string[] {
  return [...shades].map((shade, row) =>
    [..."honk"]
      .map((letter) => [...LOGO_LETTERS[letter]![row]!].map((p) => (p === "X" ? shade : " ").repeat(2)).join(""))
      .join("  ")
      .trimEnd(),
  );
}

/** The widest inside of the frame. */
const FRAME_MAX = 60;
/** The cells before a row's label: the selected mark and its spaces. */
const MARK = 3;
/** The cells from the label to its value, dots included. */
const LABEL = 24;
const NICK_FIELD = 16;
/** The frame's rows: 2 borders, the nick, the list, and 3 blank rows. */
const FRAME_ROWS = 2 + 1 + ROWS.length + 3;
/**
 * The most notices under the frame, the newest. The screen does not scroll, and a
 * command such as /help writes many lines.
 */
const MAX_NOTICES = 3;

/** `label` and dots to `width` cells, with a space on each side of the dots. */
export function leader(label: string, width: number): string {
  return `${label} ${".".repeat(Math.max(3, width - label.length - 2))} `;
}

/**
 * Why `nick` can't be a nick, or undefined: a short hint for the nick row, and the
 * reason for under the frame.
 */
export function nickProblem(nick: string): { hint: string; reason: string } | undefined {
  if (nick === "") return { hint: "type a nick", reason: "Type the nick other people will see." };
  if (!/^[A-Za-z[\]\\`_^{|}][A-Za-z0-9[\]\\`_^{|}-]*$/.test(nick)) {
    return { hint: "invalid nick", reason: "A nick has no spaces, and starts with a letter or one of [ ] \\ ` _ ^ { | }." };
  }
  return undefined;
}

/**
 * The /connect line for "another server", from what you typed in its field: the same
 * words /connect takes, such as "irc.example.org:6697 #chan". `nick` goes last unless
 * you typed one; `addsNick` says whether it did. An error when the words are not a server.
 */
export function otherServerLine(typed: string, nick: string): { line: string; addsNick: boolean } | { error: string } {
  const words = typed.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return { error: "type a host, such as irc.example.org" };
  const target = parseConnectArgs(words);
  if (typeof target === "string") return { error: target };
  const addsNick = !target.nick;
  return { line: ["/connect", ...words, ...(addsNick ? [nick] : [])].join(" "), addsNick };
}

interface WelcomeProps {
  /** The nick to start with. */
  nick: string;
  width: number;
  height: number;
  /** False while the omnibox or another overlay takes the keys. */
  focused: boolean;
  /** The config file, as shown, such as "~/.config/honk/config.json". */
  configFile: string;
  /** Lines from honk for this screen, such as the update notice or a /connect error. */
  notices: readonly ChatMessage[];
  /** Runs a line as if typed: a /connect line, or /demo. `nick` is the one on screen. */
  onRun: (line: string, nick: string) => void;
  /** A command typed or pasted outside a field, such as "/": it goes to the omnibox, which runs it. */
  onCommand: (typed: string) => void;
}

export function Welcome({ nick: startNick, width, height, focused, configFile, notices, onRun, onCommand }: WelcomeProps) {
  const [nick, setNick] = useState(startNick);
  const [editNick, setEditNick] = useState(false);
  const [selected, setSelected] = useState(0);
  const [typed, setTyped] = useState("");
  const [error, setError] = useState<string | undefined>(undefined);
  const problem = nickProblem(nick);

  const enter = () => {
    if (editNick) return setEditNick(false);
    if (selected === DEMO) return onRun("/demo", nick);
    if (selected === OTHER) {
      const result = otherServerLine(typed, nick);
      if ("error" in result) return setError(result.error);
      // A nick typed in the field is the one that counts.
      if (problem && result.addsNick) return setEditNick(true);
      return onRun(result.line, nick);
    }
    if (problem) return setEditNick(true);
    onRun(`/connect ${ROWS[selected]!.host} ${nick}`, nick);
  };

  // In a field, "/" and a paste are text: a host or a nick may hold them.
  const inField = editNick || selected === OTHER;
  useKeyboard((key) => {
    if (!focused) return;
    if (key.sequence === "/" && !inField) {
      onCommand("/");
    } else if (key.name === "tab") {
      setEditNick((e) => !e);
    } else if (key.name === "return") {
      enter();
    } else if (!editNick && (key.name === "up" || key.name === "down")) {
      setSelected((s) => (s + (key.name === "up" ? ROWS.length - 1 : 1)) % ROWS.length);
      setError(undefined);
    }
  });

  // A command pasted outside a field, such as "/connect irc.libera.chat" from the docs,
  // goes to the omnibox as if typed. In a field, the field takes the paste.
  usePaste((event) => {
    if (!focused || inField) return;
    const text = new TextDecoder().decode(event.bytes).trim();
    if (!text.startsWith("/") || text.includes("\n")) return;
    event.preventDefault();
    onCommand(text);
  });

  const inner = clamp(width - 2, MARK + LABEL + 8, FRAME_MAX);
  const valueWidth = inner - MARK - LABEL - 1;
  const shownNotices = notices.slice(-MAX_NOTICES);
  const footer = `honk remembers the servers you add. To set them up by hand, edit ${configFile} (see honk.example.json).`;
  // The blank row above the text under the frame, and the text. A notice wraps, such as
  // the one that names the Log's path. wrappedRows is never below what the screen shows,
  // so the logo goes before the frame is cut.
  const footerRows = 1 + wrappedRows(error ?? problem?.reason ?? footer, inner);
  const noticeRows = shownNotices.length > 0 ? 1 + shownNotices.reduce((n, line) => n + wrappedRows(line.text, inner), 0) : 0;
  const logo = logoLines(glyphs.logoShades);
  const logoWidth = Math.max(...logo.map(cellWidth));
  const showLogo = width >= logoWidth && height >= logo.length + 1 + FRAME_ROWS + footerRows + noticeRows;
  const { topLeft, topRight, bottomLeft, bottomRight, horizontal: across, vertical: down } = glyphs.frame;

  /** A border with `title` in the middle, or plain when the title does not fit. */
  const border = (title: string) => {
    const w = cellWidth(title);
    if (w > inner - 4) return across.repeat(inner);
    const left = Math.floor((inner - w) / 2);
    return across.repeat(left) + title + across.repeat(inner - left - w);
  };
  const omnibox = keyName("omnibox", "short");
  const keys = [`[ ${glyphs.upDown} ]`, "[ enter ]", "[ tab nick ]", ...(omnibox ? [`[ ${omnibox} ]`] : []), "[ ^C ]"];
  // The keys that fit, from the first.
  let keysTitle = "";
  for (const k of keys) {
    const next = keysTitle ? keysTitle + across.repeat(2) + k : k;
    if (cellWidth(next) > inner - 4) break;
    keysTitle = next;
  }

  const row = (key: string, children: React.ReactNode, selectedBg = false) => (
    <box key={key} flexDirection="row" height={1}>
      <text fg={theme.gutter}>{down}</text>
      <box flexDirection="row" width={inner} backgroundColor={selectedBg ? theme.bgOverlaySel : theme.bgBase}>
        {children}
      </box>
      <text fg={theme.gutter}>{down}</text>
    </box>
  );
  const blank = (key: string) => row(key, <text> </text>);
  const field = inputColors();
  const mark = (on: boolean) => <text fg={on ? theme.accent : theme.fgMuted}>{on ? ` ${glyphs.selectedRow} ` : "   "}</text>;
  const nickHint = problem?.hint ?? (editNick ? "[enter] done" : "[tab] change");

  return (
    <box width="100%" height="100%" backgroundColor={theme.bgBase} alignItems="center" justifyContent="center" flexDirection="column">
      {showLogo && (
        <box flexDirection="column" marginBottom={1}>
          {logo.map((line, i) => (
            <text key={i} fg={mix(theme.accent, theme.accentAlt, i / (logo.length - 1))}>
              {line.padEnd(logoWidth)}
            </text>
          ))}
        </box>
      )}
      <box flexDirection="column">
        <text fg={theme.gutter}>{topLeft + border(`[ honk ${VERSION} ]`) + topRight}</text>
        {blank("top")}
        {row(
          "nick",
          <>
            {mark(editNick)}
            <text fg={theme.fgSecondary}>{leader("nick", LABEL)}</text>
            {editNick ? (
              <input width={NICK_FIELD} focused={focused} value={nick} onInput={setNick} {...field} />
            ) : (
              <text fg={theme.fgBright}>{truncate(nick, NICK_FIELD).padEnd(NICK_FIELD)}</text>
            )}
            {valueWidth - NICK_FIELD - 1 >= cellWidth(nickHint) && (
              <text fg={problem ? theme.red : theme.fgDim}>{" " + nickHint}</text>
            )}
          </>,
        )}
        {blank("middle")}
        {ROWS.map(({ label, about }, i) => {
          const on = i === selected && !editNick;
          return row(
            label,
            <>
              {mark(on)}
              <text fg={on ? theme.fgBright : theme.fgPrimary}>{label}</text>
              <text fg={theme.fgDim}>{leader(label, LABEL).slice(label.length)}</text>
              {i === OTHER && on ? (
                <input
                  width={valueWidth}
                  focused={focused}
                  value={typed}
                  onInput={(text: string) => {
                    setTyped(text);
                    setError(undefined);
                  }} placeholder="irc.example.org #channel" {...field} />
              ) : (
                <text fg={on ? theme.fgSecondary : theme.fgMuted}>{truncate(about, valueWidth)}</text>
              )}
            </>,
            on,
          );
        })}
        {blank("bottom")}
        <text fg={theme.gutter}>{bottomLeft + border(keysTitle) + bottomRight}</text>
        <box flexDirection="column" width={inner + 2} paddingLeft={2} marginTop={1}>
          {error || problem ? (
            <text fg={theme.red}>{error ?? problem!.reason}</text>
          ) : (
            <text fg={theme.fgDim}>{footer}</text>
          )}
          {shownNotices.length > 0 && <text> </text>}
          {shownNotices.map((line) => (
            <text key={line.id} fg={line.kind === "error" ? theme.red : theme.fgSecondary}>
              {line.text}
            </text>
          ))}
        </box>
      </box>
    </box>
  );
}
