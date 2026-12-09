/**
 * One IRC line as data: parse a line from the server, and build one to send.
 *
 *   parseMessage("@time=x :alice!a@host PRIVMSG #honk :hi there")
 *   -> { tags: Map { "time" => "x" }, source: "alice!a@host", command: "PRIVMSG",
 *        params: ["#honk", "hi there"] }
 *
 *   formatMessage("PRIVMSG", ["#honk", "hi there"]) -> "PRIVMSG #honk :hi there"
 */

export interface Message {
  /** Unescaped values. "k" and "k=" both give "". */
  readonly tags: ReadonlyMap<string, string>;
  /** Without the ":", such as "alice!a@host" or "irc.example.org". */
  readonly source: string | undefined;
  /** Uppercase: "PRIVMSG", "470". Numerics stay strings. */
  readonly command: string;
  /** The trailing param is the last one. Never trimmed (#183). */
  readonly params: readonly string[];
}

export type Tags = ReadonlyMap<string, string> | Readonly<Record<string, string>>;

const UNESCAPES: Readonly<Record<string, string>> = { ":": ";", s: " ", r: "\r", n: "\n" };
const ESCAPES: Readonly<Record<string, string>> = {
  "\\": "\\\\",
  ";": "\\:",
  " ": "\\s",
  "\r": "\\r",
  "\n": "\\n",
};

/**
 * A tag value as the server escaped it -> the value (message-tags, "Escaping values").
 * A lone "\" at the end, and an unknown escape, lose the "\":
 *
 *   "a\sb\:c" -> "a b;c"      "abc\" -> "abc"      "a\bc" -> "abc"
 */
export function unescapeTagValue(value: string): string {
  if (!value.includes("\\")) return value;
  let out = "";
  for (let i = 0; i < value.length; i++) {
    const c = value.charAt(i);
    if (c !== "\\") {
      out += c;
      continue;
    }
    i++;
    if (i >= value.length) break;
    const next = value.charAt(i);
    out += UNESCAPES[next] ?? next;
  }
  return out;
}

function escapeTagValue(value: string): string {
  return value.replace(/[\\; \r\n]/g, (c) => ESCAPES[c] ?? c);
}

/** Shared by every line without tags, so they cost no Map. */
const NO_TAGS: ReadonlyMap<string, string> = new Map();

function skipSpaces(s: string, i: number): number {
  while (s.charCodeAt(i) === 32) i++;
  return i;
}

/**
 * Parses one line without its "\r\n". Undefined when the line has no command. An
 * unknown command or numeric is a normal message.
 */
export function parseMessage(line: string): Message | undefined {
  let i = skipSpaces(line, 0);
  let tags = NO_TAGS;
  if (line[i] === "@") {
    const sp = line.indexOf(" ", i);
    if (sp === -1) return undefined;
    const map = new Map<string, string>();
    for (const part of line.slice(i + 1, sp).split(";")) {
      if (part === "") continue;
      const eq = part.indexOf("=");
      // The last copy of a key wins (parser-tests msg-split.yaml).
      if (eq === -1) map.set(part, "");
      else map.set(part.slice(0, eq), unescapeTagValue(part.slice(eq + 1)));
    }
    tags = map;
    i = skipSpaces(line, sp + 1);
  }
  let source: string | undefined;
  if (line[i] === ":") {
    const sp = line.indexOf(" ", i);
    if (sp === -1) return undefined;
    source = line.slice(i + 1, sp);
    i = skipSpaces(line, sp + 1);
  }
  let sp = line.indexOf(" ", i);
  if (sp === -1) sp = line.length;
  const command = line.slice(i, sp).toUpperCase();
  if (command === "") return undefined;
  const params: string[] = [];
  i = sp;
  for (;;) {
    i = skipSpaces(line, i);
    if (i >= line.length) break;
    if (line[i] === ":") {
      params.push(line.slice(i + 1));
      break;
    }
    let end = line.indexOf(" ", i);
    if (end === -1) end = line.length;
    params.push(line.slice(i, end));
    i = end;
  }
  return { tags, source, command, params };
}

/** A line honk must not send: it would change meaning, or the server would cut it. */
export class InvalidLineError extends Error {
  override name = "InvalidLineError";
}

/** What marks a Buffer's key: BufferKey in types.ts is `string & KeyBrand`. */
export type KeyBrand = { readonly __bufferKey: true };

/**
 * A param of a line honk sends: any string except a Buffer's key (BufferKey in
 * types.ts). A key is folded, such as "#rust", and the server must get the name,
 * "#Rust", so the typecheck refuses a key here.
 */
export type Param = string & { readonly [K in keyof KeyBrand]?: never };

/**
 * The params of a line honk sends. `readonly Param[]` alone is not enough: TypeScript
 * widens an array literal such as `[key, text]` to string[] before it checks it, and
 * the key passes. The tuple makes it check each element:
 *
 *   send("PRIVMSG", [key, text])    type error
 *   send("PRIVMSG", [name, text])   fine, and so is any string[]
 */
export type Params = readonly [Param, ...Param[]] | readonly Param[];

/**
 * Builds a line to send, without "\r\n". The last param gets ":" when it needs one.
 * Throws InvalidLineError on CR, LF or NUL anywhere, and on a middle param that is
 * empty, has a space, or starts with ":", since that would change the line's meaning.
 */
export function formatMessage(command: string, params: Params = [], tags?: Tags): string {
  let out = "";
  const entries = tags === undefined ? [] : tags instanceof Map ? [...tags] : Object.entries(tags);
  if (entries.length > 0) {
    out = "@" + entries.map(([k, v]) => (v === "" ? k : `${k}=${escapeTagValue(v)}`)).join(";") + " ";
  }
  out += command;
  params.forEach((p, i) => {
    if (/[\r\n\0]/.test(p)) throw new InvalidLineError(`param ${i} of ${command} has CR, LF or NUL`);
    const needsColon = p === "" || p.includes(" ") || p.startsWith(":");
    if (i === params.length - 1) out += needsColon ? " :" + p : " " + p;
    else if (needsColon) throw new InvalidLineError(`middle param ${i} of ${command} is ${JSON.stringify(p)}`);
    else out += " " + p;
  });
  return out;
}

interface Source {
  readonly name: string;
  readonly user?: string;
  readonly host?: string;
}

/** "nick!user@host" -> its parts. A server name has no "!" or "@" and gives only `name`. */
export function parseSource(source: string): Source {
  const at = source.indexOf("@");
  const rest = at === -1 ? source : source.slice(0, at);
  const bang = rest.indexOf("!");
  return {
    name: bang === -1 ? rest : rest.slice(0, bang),
    ...(bang === -1 ? {} : { user: rest.slice(bang + 1) }),
    ...(at === -1 ? {} : { host: source.slice(at + 1) }),
  };
}

/** The nick (or server name) a message comes from, "" when it has no source. */
export function nickOf(m: Message): string {
  const s = m.source;
  if (s === undefined) return "";
  // As parseSource(s).name, without the object: it runs several times for each line.
  let end = s.indexOf("@");
  if (end === -1) end = s.length;
  const bang = s.indexOf("!");
  return s.slice(0, bang !== -1 && bang < end ? bang : end);
}

const SERVER_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?Z$/;

/**
 * The server-time format, "YYYY-MM-DDThh:mm:ss.sssZ" in UTC, as ms. All six lab servers
 * send exactly that. The fraction is optional here, for old bouncers. Anything else
 * gives undefined: Date.parse would read "2026-11-28T10:00:00" as local time and
 * "2026-02-31" as March 3.
 */
export function parseServerTime(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const m = SERVER_TIME.exec(value);
  if (!m) return undefined;
  const [y, mo, d, h, mi, s] = m.slice(1, 7).map(Number);
  if (y === undefined || mo === undefined || d === undefined) return undefined;
  if (h === undefined || mi === undefined || s === undefined) return undefined;
  const fraction = Number((m[7] ?? "0").padEnd(3, "0").slice(0, 3));
  const ms = Date.UTC(y, mo - 1, d, h, mi, s, fraction);
  const back = new Date(ms);
  if (back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) return undefined;
  if (h > 23 || mi > 59 || s > 60) return undefined;
  return ms;
}

/**
 * The IRCv3 timestamp parameter that CHATHISTORY and MARKREAD use, for a time in ms:
 *
 *   timestampParam(Date.parse("2026-11-26T22:00:00Z"))
 *   -> "timestamp=2026-11-26T22:00:00.000Z"
 */
export function timestampParam(ms: number): string {
  return `timestamp=${new Date(ms).toISOString()}`;
}

/**
 * The time of a "timestamp=..." parameter, in ms. Undefined for "*" or anything else.
 * Stricter than ircLine.ts's parseTimestampParam: it takes only the server-time format.
 */
export function parseTimestampParam(value: string | undefined): number | undefined {
  if (!value?.startsWith("timestamp=")) return undefined;
  return parseServerTime(value.slice("timestamp=".length));
}
