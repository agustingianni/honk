/**
 * The words honk shows for what servers and the network report: error numerics,
 * connection failures, rejected TLS certificates, WHOIS replies and standard replies.
 * No raw names such as "err_bannedfromchan" reach the screen.
 *
 * These are pure functions, so tests can check every wording. IrcManager decides where
 * each line goes.
 */

import { hostPort } from "./protocol/socks5.ts";
import { oneLine } from "../safeText.ts";
import { command, lines } from "./messageLines.ts";
import { isLoopbackHost } from "../net/addressScope.ts";
import { serverTime } from "./eventText.ts";
import { defaultStsPath } from "../state.ts";
import { stsHost } from "./protocol/sts.ts";
import { isBuiltWrong, isCertErrorCode, isPinnable, PIN_MISMATCH, TLS_HANDSHAKE_TIMEOUT, type CertError } from "./protocol/certErrors.ts";
import type { Fatal } from "./protocol/registration.ts";
import { PASSWORD_READ_AGAIN } from "./protocol/session.ts";

/**
 * The error numerics honk has words for, by number, with the usual ircd source names that
 * the texts below are keyed by. Another 4xx or 5xx shows as an error with the server's
 * text, and another reply shows its text as a normal line, unless the manager handles it
 * on its own (WHOIS, NAMES, MOTD, ...) or hides it (QUIET_NUMERICS in manager.ts).
 */
export const ERROR_NUMERICS: Readonly<Record<string, string>> = {
  "381": "rpl_youreoper",
  "400": "err_unknownerror",
  "401": "err_nosuchnick",
  "402": "err_nosuchserver",
  "403": "err_nosuchchannel",
  "404": "err_cannotsendtochan",
  "405": "err_toomanychannels",
  "406": "err_wasnosuchnick",
  "407": "err_toomanytargets",
  "408": "err_nosuchservice",
  "409": "err_noorigin",
  "411": "err_norecipient",
  "412": "err_notexttosend",
  "413": "err_notoplevel",
  "414": "err_wildtoplevel",
  "415": "err_badmask",
  "416": "err_toomanymatches",
  "419": "err_lengthtruncated",
  "421": "err_unknowncommand",
  "422": "err_nomotd",
  "423": "err_noadmininfo",
  "424": "err_fileerror",
  "425": "err_noopermotd",
  "429": "err_toomanyaway",
  "430": "err_eventnickchange",
  "431": "err_nonicknamegiven",
  "432": "err_erroneusnickname",
  "433": "err_nicknameinuse",
  "436": "err_nickcollision",
  "437": "err_unavailresource",
  "438": "err_nicktoofast",
  "439": "err_targettoofast",
  "440": "err_servicesdown",
  "441": "err_usernotinchannel",
  "442": "err_notonchannel",
  "443": "err_useronchannel",
  "444": "err_nologin",
  "445": "err_summondisabled",
  "446": "err_usersdisabled",
  "447": "err_nonickchange",
  "449": "err_notimplemented",
  "451": "err_notregistered",
  "452": "err_idcollision",
  "453": "err_nicklost",
  "455": "err_hostilename",
  "456": "err_acceptfull",
  "457": "err_acceptexist",
  "458": "err_acceptnot",
  "459": "err_nohiding",
  "460": "err_notforhalfops",
  "461": "err_needmoreparams",
  "462": "err_alreadyregistered",
  "463": "err_nopermforhost",
  "464": "err_passwdmismatch",
  "465": "err_yourebannedcreep",
  "467": "err_keyset",
  "468": "err_invalidusername",
  "469": "err_linkset",
  "470": "err_linkchannel",
  "471": "err_channelisfull",
  "472": "err_unknownmode",
  "473": "err_inviteonlychan",
  "474": "err_bannedfromchan",
  "475": "err_badchannelkey",
  "476": "err_badchanmask",
  "477": "err_needreggednick",
  "478": "err_banlistfull",
  "479": "err_badchanname",
  "481": "err_noprivileges",
  "482": "err_chanoprivsneeded",
  "483": "err_cantkillserver",
  "484": "err_restricted",
  "485": "err_uniqoprivsneeded",
  "486": "err_nononreg",
  "488": "err_tslesschan",
  "489": "err_secureonlychan",
  "491": "err_nooperhost",
  "493": "err_nofeature",
  "494": "err_badfeature",
  "495": "err_badlogtype",
  "496": "err_badlogsys",
  "497": "err_badlogvalue",
  "498": "err_isoperlchan",
  "499": "err_chanownprivneeded",
  "501": "err_umodeunknownflag",
  "502": "err_usersdontmatch",
  "503": "err_ghostedclient",
  "504": "err_usernotonserv",
  "511": "err_silelistfull",
  "512": "err_toomanywatch",
  "513": "err_badping",
  "515": "err_badexpire",
  "516": "err_dontcheat",
  "517": "err_disabled",
  "522": "err_whosyntax",
  "523": "err_wholimexceed",
  "525": "err_remotepfx",
  "526": "err_pfxunroutable",
  "550": "err_badhostmask",
  "551": "err_hostunavail",
  "552": "err_usingsline",
  "710": "rpl_knock",
  "711": "rpl_knockdlvr",
  "712": "err_toomanyknock",
  "713": "err_chanopen",
  "714": "err_knockonchan",
  "716": "err_targumodeg",
  "717": "rpl_targnotify",
  "734": "err_monlistfull",
  "902": "err_nicklocked",
  "904": "err_saslfail",
  "905": "err_sasltoolong",
  "906": "err_saslaborted",
  "907": "err_saslalready",
  "908": "rpl_saslmechs",
};

/** A 4xx or 5xx numeric: the server refused something. */
export const isErrorNumeric = (code: string): boolean => /^[45]\d\d$/.test(code);

/**
 * What an error numeric answers, which decides where honk shows it:
 *
 * - "join": a JOIN failed. The first word after your nick is the channel.
 * - "message": a PRIVMSG or NOTICE was refused. The first word is its target.
 * - "nick": a nick you asked for. It names a nick, not a buffer, so it stays where you are.
 *
 * Other errors go to the buffer they name, if one is open. err_nosuchchannel answers both
 * a JOIN and a message, so it counts as both.
 */
const ERROR_KINDS: Record<string, readonly ("join" | "message" | "nick")[]> = {
  err_nosuchchannel: ["join", "message"],
  err_toomanychannels: ["join"],
  err_channelisfull: ["join"],
  err_inviteonlychan: ["join"],
  err_bannedfromchan: ["join"],
  err_badchannelkey: ["join"],
  err_badchanmask: ["join"],
  err_badchanname: ["join"],
  err_needreggednick: ["join"],
  err_secureonlychan: ["join"],
  err_cannotsendtochan: ["message"],
  err_nosuchnick: ["message"],
  err_nononreg: ["message"],
  err_targumodeg: ["message"],
  err_nonicknamegiven: ["nick"],
  err_erroneusnickname: ["nick"],
  err_nicknameinuse: ["nick"],
  err_nickcollision: ["nick"],
  err_unavailresource: ["nick"],
  err_nicktoofast: ["nick"],
};

/** An error with no name, such as "480 #busy :Cannot join channel (throttled)", may answer a JOIN. */
export function isErrorKind(name: string, kind: "join" | "message" | "nick"): boolean {
  return ERROR_KINDS[name]?.includes(kind) ?? (kind === "join" && isErrorNumeric(name));
}

/** Numerics described here that report something that worked, so they show as normal lines. */
const INFO_REPLIES = new Set(["rpl_targnotify", "rpl_youreoper", "rpl_knock", "rpl_knockdlvr"]);

/** How a numeric's line shows: "error" for a failure, "system" for information. */
export function replyKind(name: string): "error" | "system" {
  return INFO_REPLIES.has(name) ? "system" : "error";
}

type Describe = (subject: string[], text: string) => string | null;

/** "Cannot join channel (+b)" adds nothing to "Can't join #x: you are banned". */
const joinError =
  (reason: string): Describe =>
  ([channel = "the channel"]) =>
    `Can't join ${channel}: ${reason}.`;

const badChannelName: Describe = ([channel = "That"]) => `${channel} is not a valid channel name.`;

/**
 * A server's text as the end of a sentence, on one row and without its final periods:
 * "Account created." -> "Account created", for "...: <reason>."
 */
export const reasonOf = (text: string) => oneLine(text).trim().replace(/\.+$/, "");

const ERROR_TEXT: Record<string, Describe> = {
  err_nosuchnick: ([target = "That nick"]) => `${target} is not on this server.`,
  err_nosuchserver: ([target = "That server"]) => `${target} is not a server on this network.`,
  err_nosuchchannel: ([channel = "That channel"]) => `${channel} does not exist.`,
  // "Cannot send to channel" alone says nothing new; "(+m)" or "You need voice" does.
  err_cannotsendtochan: ([channel = "the channel"], text) =>
    /^cannot send to (channel|nick\/channel)\.?$/i.test(text.trim()) || !text.trim()
      ? `Your message was not sent to ${channel}.`
      : `Your message was not sent to ${channel}: ${reasonOf(text)}.`,
  err_toomanychannels: joinError("you are in too many channels"),
  err_wasnosuchnick: ([nick = "That nick"]) => `The server has no record of ${nick}.`,
  err_toomanytargets: ([target = "that"], text) =>
    `Too many targets for ${target}: ${reasonOf(text)}.`,
  err_norecipient: () => "The message has no recipient.",
  err_notexttosend: () => "There is no text to send.",
  err_unknowncommand: ([command = "That command"]) =>
    `The server does not know the command ${command}.`,
  // Many servers have no MOTD. That is not something to show as an error.
  err_nomotd: () => null,
  err_nonicknamegiven: () => "No nick was given.",
  err_erroneusnickname: ([nick = "That nick"]) => `${nick} can't be used as a nick.`,
  err_nicknameinuse: ([nick = "That nick"]) => `The nick ${nick} is taken.`,
  err_nickcollision: ([nick = "That nick"]) => `The nick ${nick} collided with another user.`,
  err_unavailresource: ([name = "That nick"]) =>
    `${name} is not available right now. Try again later.`,
  // The server's text says how long to wait, which is the useful part.
  err_nicktoofast: (_, text) =>
    text.trim() ? `${reasonOf(text)}.` : "You changed nick too fast. Wait a little.",
  err_targettoofast: (_, text) =>
    text.trim() ? `${reasonOf(text)}.` : "You are sending too fast. Wait a little.",
  err_usernotinchannel: ([nick = "They", channel = "the channel"]) =>
    `${nick} is not in ${channel}.`,
  err_notonchannel: ([channel = "that channel"]) => `You are not in ${channel}.`,
  err_useronchannel: ([nick = "They", channel = "the channel"]) =>
    `${nick} is already in ${channel}.`,
  err_notregistered: () => "The server has not finished logging you in yet.",
  err_needmoreparams: ([command = "The command"]) => `${command} needs more parameters.`,
  err_alreadyregistered: () => "You are already logged in to this server.",
  // At login, the end of the attempt says it instead (see describeEnd). After it, only
  // OPER gets 464.
  err_passwdmismatch: () => "The password is wrong.",
  err_yourebannedcreep: (_, text) => `You are banned from this server: ${reasonOf(text)}.`,
  err_channelisfull: joinError("it is full"),
  err_unknownmode: ([mode = "That mode"]) => `${mode} is not a mode this server knows.`,
  err_inviteonlychan: joinError("it is invite-only. Someone in it must /invite you"),
  err_bannedfromchan: joinError("you are banned from it"),
  err_badchannelkey: ([channel = "the channel"]) =>
    `Can't join ${channel}: it needs a key. Type /join ${channel} <key>.`,
  err_badchanmask: badChannelName,
  err_badchanname: badChannelName,
  err_needreggednick: joinError("you must be logged in to a registered account (SASL)"),
  err_secureonlychan: joinError("it only allows TLS connections"),
  err_banlistfull: ([channel = "the channel"]) => `The ban list of ${channel} is full.`,
  err_noprivileges: () => "Only IRC operators can do that.",
  rpl_youreoper: () => "You are now an IRC operator.",
  err_nooperhost: (_, text) =>
    text.trim()
      ? `You can't become an IRC operator: ${reasonOf(text)}.`
      : "You can't become an IRC operator from this host, or with that name.",
  // "710 #secret bob!b@host :has asked for an invite.": to the operators of #secret.
  // Another text, such as InspIRCd's "is KNOCKing: let me in", can hold their message.
  rpl_knock: ([channel = "your channel", mask = "Someone"], text) => {
    const nick = mask.split("!")[0];
    const said = reasonOf(text.trim());
    const more = said && !/^has asked for an invite$/i.test(said) ? ` (${said})` : "";
    return `${nick} asks to join ${channel}${more}.\nTo let them in, type:` + command(`/invite ${nick} ${channel}`);
  },
  rpl_knockdlvr: ([channel = "the channel"]) => `Your knock on ${channel} was delivered to its operators.`,
  err_toomanyknock: ([channel = "that channel"], text) =>
    `You can't knock on ${channel} again yet${text.trim() ? `: ${reasonOf(text)}` : ""}.`,
  err_chanopen: ([channel = "That channel"]) => `${channel} is open, so there is no need to knock. Type /join ${channel}.`,
  err_knockonchan: ([channel = "that channel"]) => `You are already in ${channel}.`,
  err_chanoprivsneeded: ([channel = "the channel"]) =>
    `You must be a channel operator in ${channel} to do that.`,
  err_restricted: () => "Your connection is restricted, so the server refused that.",
  err_nononreg: ([nick = "That user"]) =>
    `${nick} only takes messages from users logged in to a registered account.`,
  err_targumodeg: ([nick = "That user"]) =>
    `${nick} only takes messages from people they allowed. The server told them you wrote.`,
  rpl_targnotify: ([nick = "That user"]) => `${nick} was told that you wrote.`,
  err_umodeunknownflag: ([mode]) =>
    mode
      ? `The server does not know the user mode ${mode}.`
      : "The server does not know that user mode.",
  err_usersdontmatch: () => "You can only change your own user modes.",
  err_nicklocked: () => "Login failed: your account's nick is locked.",
  // honk's SASL modes stop the connection on a failed login, and that connection error
  // already says "Login failed" (see describeEnd).
  err_saslfail: () => null,
  err_sasltoolong: () => "Login failed: the SASL message was too long.",
  err_saslaborted: () => "Login was aborted.",
  err_saslalready: () => null,
};

/**
 * The text for an error numeric. `subject` is the params between your nick and the
 * trailing text, such as ["#secret"]. Null means show nothing.
 */
export function describeErrorReply(name: string, subject: string[], text: string): string | null {
  const describe = ERROR_TEXT[name];
  if (describe) return describe(subject, text);
  const reason = oneLine(text).trim();
  if (!subject.length) return reason || null;
  const about = oneLine(subject.join(" "));
  return reason ? `${about}: ${reason}` : about;
}

/** "Where" in connection messages: "irc.libera.chat:6697". */
export interface Endpoint {
  host: string;
  port: number;
}

const UNTRUSTED_ISSUER = "it is signed by an authority this computer does not trust";

/** The TLS certificate errors honk knows (certErrors.ts), and how it words each one. */
export const CERT_REASONS: Readonly<Record<CertError, string>> = {
  DEPTH_ZERO_SELF_SIGNED_CERT: "it is self-signed",
  SELF_SIGNED_CERT_IN_CHAIN: "it is signed by a self-signed certificate",
  CERT_HAS_EXPIRED: "it has expired",
  CERT_NOT_YET_VALID: "it is not valid yet",
  ERR_TLS_CERT_ALTNAME_INVALID: "it is for a different host name",
  UNABLE_TO_VERIFY_LEAF_SIGNATURE: UNTRUSTED_ISSUER,
  UNABLE_TO_GET_ISSUER_CERT: UNTRUSTED_ISSUER,
  UNABLE_TO_GET_ISSUER_CERT_LOCALLY: UNTRUSTED_ISSUER,
  CERT_REVOKED: "it was revoked",
  INVALID_PURPOSE: "it is not made for a server",
  PATH_LENGTH_EXCEEDED: "its chain has more authorities than its root allows",
  CERT_SIGNATURE_FAILURE: "its signature does not match its content",
  INVALID_CA: "it is signed by a certificate that is not a certificate authority",
  CERT_CHAIN_TOO_LONG: "its chain is too long",
  UNABLE_TO_DECRYPT_CERT_SIGNATURE: "its signature can't be read",
  UNABLE_TO_DECODE_ISSUER_PUBLIC_KEY: "the key of the authority that signed it can't be read",
  ERROR_IN_CERT_NOT_BEFORE_FIELD: "its start date is malformed",
  ERROR_IN_CERT_NOT_AFTER_FIELD: "its end date is malformed",
  [PIN_MISMATCH]: 'it does not match "tlsFingerprint" in your config',
};

type TlsFailed = Extract<Fatal, { code: "tls-failed" }>;

/** What describeEnd knows about a server beyond its endpoint, for a certificate error. */
interface CertErrorOptions {
  pinFromCommand?: boolean;
  fromConfig?: boolean;
  proxied?: boolean;
  serverName?: string | undefined;
}

/**
 * The message for a rejected TLS certificate: what happened, then what to do, with each
 * command and config line on a line of its own. honk stops reconnecting after it.
 * `pinFromCommand`: the server's pin came from /trust or -fingerprint, not the config.
 * `fromConfig`: the server is in the config file. For one you added, the /trust reply
 * says how honk keeps the pin (trust.ts), so the text names no config line for it.
 * `proxied`: the connection went through a proxy (#377).
 * `serverName`: the server's "tlsServerName", the name honk checked instead of the host (#489).
 */
function describeCertError(code: string, at: Endpoint, f: TlsFailed, { pinFromCommand = false, fromConfig = true, proxied = false, serverName }: CertErrorOptions = {}): string {
  const { stsUntil, names = [], fingerprint } = f;
  const where = `The TLS certificate of ${hostPort(at.host, at.port)} was rejected`;
  if (code === PIN_MISMATCH) {
    // The value shown came from whoever answered, maybe someone in between. A pin from
    // the config changes only there (trust.ts), and honk reads the config when it starts.
    const pin = pinFromCommand ? "the fingerprint you gave honk" : '"tlsFingerprint" in your config';
    const sent = fingerprint ? ` (the server sent ${fingerprint})` : "";
    const fix = pinFromCommand
      ? "If you typed it wrong, or the server got a new certificate, check its fingerprint on the server itself, then type:" +
        command("/trust <fingerprint>")
      : `If the server got a new certificate, check its fingerprint on the server itself, put that in your config, and ${RESTART}.`;
    return lines(`${where}: it does not match ${pin}${sent}.`, `${STOPPED} Someone may be between you and the server.`, fix);
  }
  if (serverName && code === "ERR_TLS_CERT_ALTNAME_INVALID") {
    // The user named the server: a pin or a tunnel would only hide a wrong name.
    const reason = names.length ? `it is for ${listNames(names)}, not ${serverName}` : `it is not for ${serverName}`;
    return lines(`${where}: ${reason} (tlsServerName).`, STOPPED, `Check "tlsServerName" in your config, then ${RESTART}.`);
  }
  // "it is for ircs.overthewire.org, not irc.overthewire.org": the name was close.
  const reason = names.length
    ? `it is for ${listNames(names)}, not ${at.host}`
    : isCertErrorCode(code)
      ? CERT_REASONS[code]
      : `the check failed (${code})`;
  const rejected = lines(`${where}: ${reason}.`, STOPPED);
  // The user decides: honk never trusts a certificate on its own.
  if (f.pinnable) {
    // With the fingerprint known, /trust alone pins it (ServerState.rejectedFingerprint):
    // the fingerprint is long, and a narrow pane wraps it, so it is hard to copy.
    const check = fingerprint
      ? lines(
          "Its SHA-256 fingerprint is:" + command(fingerprint),
          "If this is your own server, check that it matches the one on the server, then type:" + command("/trust"),
        )
      : "If this is your own server, get the SHA-256 fingerprint of its certificate, then type:" + command("/trust <fingerprint>");
    if (!fromConfig) return lines(rejected, check);
    return lines(rejected, check, trustAtStart(fingerprint ?? "<fingerprint>"));
  }
  if (stsUntil === undefined) {
    // A trusted authority signed it: the host is right, but the certificate is not.
    if (isBuiltWrong(code)) return lines(rejected, "The certificate is built wrong, and only whoever runs the server can fix it. " + TRY_AGAIN);
    // The check comes first: a loopback host can also be a typo. Then, for "ssh -L
    // 6697:irc.libera.chat:6697" and host 127.0.0.1, the far server's certificate: only
    // the name failed, so its chain passed, and it is the real one for the names it lists.
    // ssh -D first, as it keeps the full check (#377), then tlsServerName, which keeps it
    // too, with the tunnel (#489). Through a proxy, a loopback host is the proxy's machine, not a tunnel.
    const check = lines(rejected, "Check the host and port, then type:" + command("/connect"));
    if (code !== "ERR_TLS_CERT_ALTNAME_INVALID" || !isLoopbackHost(at.host) || proxied) return check;
    const to = names.length ? ` to ${listNames(names)}` : "";
    const name = names.find((n) => !n.includes("*")) ?? "<the server's name>";
    return lines(
      check,
      `If this is an SSH tunnel${to}, use this instead, which keeps the full certificate check:` + command("ssh -D 1080 <your SSH host>"),
      "Then add this to the server in your config:" + command(`"host": "${name}", "proxy": "socks5h://127.0.0.1:1080"`),
      `Or keep the tunnel, and add this to the server in your config, then ${RESTART}:` + command(`"tlsServerName": "${name}"`),
    );
  }
  // The config said no TLS: say where the TLS came from, but offer no plain-text retry (the sts spec).
  const until = new Date(stsUntil).toISOString().slice(0, 10);
  return lines(
    rejected,
    `honk uses TLS for ${at.host} because the server asked for it (STS) until ${until}, and won't fall back to plain text.`,
    `To stop that, remove "${stsHost(at.host) ?? at.host}" from ${defaultStsPath()}, then type:` + command("/connect"),
  );
}

/** The config line that keeps a pin after honk quits. */
function trustAtStart(fingerprint: string): string {
  return "To trust it at every start, add this to the server in your config:" + command(`"tlsFingerprint": "${fingerprint}"`);
}

/** "a", "a or b", "a, b or c", "a, b, c or 2 more": a certificate can hold hundreds. */
function listNames(names: readonly string[]): string {
  // A server picks these, so each one is cut: a name can be kilobytes long.
  // On one row too: a "\n" in a name would start a line of honk's message.
  const shown = names.slice(0, 3).map((n) => oneLine(n.length > 100 ? `${n.slice(0, 100)}...` : n));
  const more = names.length - shown.length;
  if (more > 0) return `${shown.join(", ")} or ${more} more`;
  return shown.length === 1 ? shown[0]! : `${shown.slice(0, -1).join(", ")} or ${shown.at(-1)}`;
}

/** One line for a socket error by its code, or null for a code honk has no words for. */
function describeSocketError(code: string, at: Endpoint): string | null {
  const where = hostPort(at.host, at.port);
  switch (code) {
    case "ECONNREFUSED":
      return `${where} refused the connection. Check the host and port.`;
    case "ENOTFOUND":
    case "EAI_AGAIN":
    case "EAI_NONAME":
      return `Could not find the host ${at.host}. Check the name and your network.`;
    case "ETIMEDOUT":
      return `${where} did not answer.`;
    case "EHOSTUNREACH":
    case "ENETUNREACH":
    case "ENETDOWN":
      return `Can't reach ${where}. Check your network.`;
    case "ECONNRESET":
    case "EPIPE":
      return `${where} closed the connection.`;
    case TLS_HANDSHAKE_TIMEOUT:
      return `${where} took the connection but did not finish the TLS handshake. Check the port, and that the server uses TLS on it.`;
    default:
      return null;
  }
}

/** How a connection attempt ended, as the protocol layer says it (SessionState "waiting" or "stopped"). */
export interface SessionEnd {
  why: string;
  /** The socket or TLS error code. */
  code?: string;
  fatal?: Fatal;
}

const STOPPED = "honk stopped reconnecting.";
/** After STOPPED, when nothing needs to change first. */
const TRY_AGAIN = "To try again, type:" + command("/connect");

/** After advice to change the config: honk reads the file only when it starts, so /connect would not see it. */
const RESTART = "start honk again";

/** How to log in with another nick. */
function anotherNickHint(host: string): string {
  return "To try another nick, type:" + command(`/connect ${host} <nick>`);
}

/**
 * The line for a finished login (001): where, how, and as whom. When the server refused
 * the nick you asked for, it says so, and how to change it:
 *
 *   -> "Connected to ircs.overthewire.org:6697 (TLS) as goose."
 *   -> "Connected to irc.example.org:7000 (no TLS) as goose_, because goose was not available.
 *       To choose another nick, type:
 *         /nick <nick>"
 */
export function connectedText(c: { host: string; port: number; how: string; nick: string; refused: string | undefined }): string {
  const as =
    c.refused === undefined
      ? `${c.nick}.`
      : lines(`${c.nick}, because ${c.refused} was not available.`, "To choose another nick, type:" + command("/nick <nick>"));
  return `Connected to ${hostPort(c.host, c.port)} (${c.how}) as ${as}`;
}

/**
 * After the first login to a server you added with /connect or --server. honk saves it in
 * its state file, not the config (docs/adr/0006):
 *
 *   -> "honk will remember ircs.overthewire.org and connect to it at the next start.
 *       To keep it in your config file, type:
 *         /save
 *       To forget it, type this here:
 *         /close"
 */
export function rememberText(host: string): string {
  return lines(
    `honk will remember ${host} and connect to it at the next start.`,
    "To keep it in your config file, type:" + command("/save"),
    "To forget it, type this here:" + command("/close"),
  );
}

/**
 * When a link on the command line adds a server (honk ircs://host).
 * A web page can make that link, so honk does not remember it (docs/adr/0006):
 *
 *   -> "honk will not open ircs.overthewire.org at the next start: it came from a link.
 *       To keep it in your config file, type:
 *         /save"
 */
export function linkText(host: string): string {
  return lines(`honk will not open ${host} at the next start: it came from a link.`, "To keep it in your config file, type:" + command("/save"));
}

/**
 * After /close of a server honk remembered:
 *
 *   -> "honk forgot ircs.overthewire.org.
 *       To add it again, type:
 *         /connect ircs.overthewire.org"
 */
export function forgotText(host: string): string {
  return lines(`honk forgot ${host}.`, "To add it again, type:" + command(`/connect ${host}`));
}

/**
 * Which Network a host led to, from this connection's 005 NETWORK. It shows a surprise
 * such as overthewire's port 6667, which answers as another network:
 *
 *   -> "irc.overthewire.org:6667 is the SmashTheStack network."
 */
export function networkText(host: string, port: number, network: string): string {
  return `${hostPort(host, port)} is the ${network} network.`;
}

/**
 * The message for an attempt that ended, or null when there is nothing to say (the server
 * closed the link with no reason: "Connection lost." says it). A fatal end says why
 * honk stopped reconnecting, and what to do, on lines of their own (messageLines.ts).
 * `proxyHost`: the host of the proxy the connection went through, if any.
 * `serverName`: the server's "tlsServerName", if it has one (#489).
 *
 *   { why: "connect ECONNREFUSED", code: "ECONNREFUSED" }
 *     -> "irc.example.org:6697 refused the connection. Check the host and port."
 *   { why: "banned", fatal: { code: "banned", text: "K-lined" } }
 *     -> "You are banned from this server: K-lined.
 *         honk stopped reconnecting.
 *         To try again, type:
 *           /connect"
 */
export function describeEnd(
  end: SessionEnd,
  at: Endpoint,
  o: { pinFromCommand?: boolean; fromConfig?: boolean; proxyHost?: string | undefined; serverName?: string | undefined } = {},
): string | null {
  const f = end.fatal;
  if (f) {
    switch (f.code) {
      case "tls-failed":
        return describeCertError(end.code ?? f.text, at, f, {
          pinFromCommand: o.pinFromCommand,
          fromConfig: o.fromConfig,
          proxied: o.proxyHost !== undefined,
          serverName: o.serverName,
        });
      case "sasl-failed": {
        const failed = lines("Login failed: the server rejected the account name or password.", STOPPED);
        if (!f.plainMayWork) return lines(failed, `Check the account and password in your config, then ${RESTART}.`);
        return lines(
          failed,
          "Check the account and password in your config.",
          "If they are right, the server may have no SCRAM key for the account. To try PLAIN after SCRAM, add this to the server in your config:" +
            command('"authMethod": "sasl"'),
          `Then ${RESTART}.`,
        );
      }
      case "sasl-unavailable":
        return lines(
          "Login failed: this server does not offer SASL login.",
          STOPPED,
          `Remove the password from your config, or set authMethod, then ${RESTART}.`,
        );
      case "sasl-mech-unavailable": {
        const allowed = f.offered.length > 0 ? `this server only allows ${f.offered.join(", ")}` : "this server does not say which SASL methods it allows";
        return lines(
          `Login failed: honk asked to log in with SASL ${f.wanted}, but ${allowed}.`,
          STOPPED,
          'Check authMethod in your config: "sasl" is SCRAM or PLAIN, "scram" is SCRAM-SHA-512 or SCRAM-SHA-256, "saslExternal" is EXTERNAL.',
          `Then ${RESTART}.`,
        );
      }
      case "sasl-aborted":
        // A server that fails its own proof may be an impostor: no config change to suggest.
        return lines(`Login failed: ${f.text}`, STOPPED, TRY_AGAIN);
      case "nick-refused":
        return lines(`The server refused the nick ${f.nick}${f.text ? `: ${reasonOf(f.text)}` : ""}.`, STOPPED, anotherNickHint(at.host));
      case "password-refused":
        return lines("The server password is wrong.", STOPPED, `Check serverPassword in your config, then ${RESTART}.`);
      case "password-command":
        // It may only have waited too long for a touch or a passphrase: /connect runs it again.
        return lines(`Login failed: ${reasonOf(f.text)}.`, STOPPED, "Check the command in your config. To run it again, type:" + command("/connect"));
      case "plaintext-password": {
        // Not STOPPED: honk never logged in, so there was nothing to reconnect.
        const address = f.address && f.address !== at.host ? ` (${f.address})` : "";
        const why = f.noCap ? "the server did not answer CAP, so honk can't tell if it offers TLS, and without TLS" : "without TLS,";
        const held = `Not logging in to ${hostPort(at.host, at.port)}${address}: ${why} your password would go out in plain text.`;
        const allow = command('"allowPlaintextPassword": true');
        // ssh -D to a bouncer: through a proxy on this machine, the server's loopback is
        // the far machine's. Words only: the password still waits for the key (#475).
        if (o.proxyHost !== undefined && isLoopbackHost(o.proxyHost) && isLoopbackHost(at.host)) {
          return lines(
            held,
            `Through a proxy on this machine, such as ssh -D, ${at.host} is the far machine's own loopback, so the password stays inside the tunnel unless the proxy sends it on in plain text.`,
            `Turn TLS on, or, if it does not, add this to the server in your config, then ${RESTART}:` + allow,
          );
        }
        return lines(held, `Turn TLS on, or add this to the server in your config, then ${RESTART}:` + allow);
      }
      case "proxy-cert": {
        // As for a server's certificate, but never /trust or a pin: only a CA vouches for a proxy.
        const rejected = `Connection problem with ${hostPort(at.host, at.port)}: the certificate of the proxy ${hostPort(f.host, f.port)} was rejected`;
        if (isPinnable(f.certCode)) {
          // The system's CAs and NODE_EXTRA_CA_CERTS are read when honk starts. A hotel's
          // login page may answer in the proxy's place: that one goes away by itself.
          return lines(
            `${rejected}: ${f.certCode}. honk trusts only proxy certificates your system trusts: add the proxy's CA to the system, or set NODE_EXTRA_CA_CERTS.`,
            STOPPED,
            `After you add the CA, ${RESTART}.`,
            "If the network was in the way for a while, such as a hotel's login page, type:" + command("/connect"),
          );
        }
        if (f.certCode === "ERR_TLS_CERT_ALTNAME_INVALID") {
          const reason = f.names?.length ? `it is for ${listNames(f.names)}, not ${f.host}` : `it is not for ${f.host}`;
          return lines(`${rejected}: ${reason}.`, STOPPED, `Write the name it is for in "proxy" in your config, then ${RESTART}.`);
        }
        return lines(`${rejected}: ${CERT_REASONS[f.certCode]}.`, STOPPED, "Whoever runs the proxy must give it a valid certificate. " + TRY_AGAIN);
      }
      case "no-tls":
        return lines(
          `${hostPort(at.host, at.port)} does not offer TLS.`,
          STOPPED,
          "Without TLS, anyone on the network path can read your messages. To connect anyway, type:" +
            command(`/connect -notls ${at.host} ${at.port}`),
          `Or add this to the server in your config, then ${RESTART}:` + command('"tls": false'),
        );
      case "banned":
        return lines(`You are banned from this server${f.text ? `: ${reasonOf(f.text)}` : ""}.`, STOPPED, TRY_AGAIN);
    }
  }
  const why = end.why;
  if (why === PASSWORD_READ_AGAIN) return "The server refused the password. It may have changed since honk read it: honk runs the password command again.";
  const problem = `Connection problem with ${hostPort(at.host, at.port)}: ${reasonOf(why)}.`;
  if (end.code) return describeSocketError(end.code, at) ?? problem;
  if (why.startsWith("server said: ")) {
    return `The server closed the connection: ${reasonOf(why.slice("server said: ".length))}.`;
  }
  if (why.startsWith("ping timeout")) return "The server stopped answering (ping timeout).";
  let m = /^connect timed out after (\d+) s$/.exec(why);
  if (m) return `Connection timed out after ${m[1]}s.`;
  m = /^no welcome after (\d+) s$/.exec(why);
  if (m) return `The server did not finish logging you in after ${m[1]}s.`;
  m = /^SASL: the server's services did not answer in (\d+) s$/.exec(why);
  if (m) return `Login failed: the server's login service did not answer in ${m[1]}s.`;
  m = /^STS: moving to TLS on port (\d+)$/.exec(why);
  if (m) return `The server asks for TLS, so honk connects again on port ${m[1]}.`;
  if (why === "connection closed by the server") return null;
  return problem;
}

/** "3 minutes", "1 hour", "2 days". */
export function formatDuration(seconds: number): string {
  const units: [number, string][] = [
    [86_400, "day"],
    [3_600, "hour"],
    [60, "minute"],
  ];
  for (const [size, name] of units) {
    if (seconds >= size) {
      const n = Math.floor(seconds / size);
      return `${n} ${name}${n === 1 ? "" : "s"}`;
    }
  }
  const s = Math.max(0, Math.floor(seconds));
  return `${s} second${s === 1 ? "" : "s"}`;
}

export interface WhoisInfo {
  nick: string;
  username?: string;
  host?: string;
  realname?: string;
  channels?: string[];
  server?: string;
  serverInfo?: string;
  idle?: number;
  away?: string;
  operator?: string;
  /** The other lines, such as "alice is logged in as alice", in the order they came. */
  details?: string[];
}

/** "~alice@example.org (Alice Liddell)": a real name the same as the nick is left out. */
function userText(p: { nick: string; username?: string; host?: string; realname?: string }): string {
  const mask = [p.username, p.host].filter(Boolean).join("@");
  return p.realname && p.realname !== p.nick ? `${mask} (${p.realname})` : mask;
}

/** "irc.example.org (Example network)". */
function serverText(p: { server?: string; serverInfo?: string }): string {
  return p.serverInfo ? `${p.server} (${p.serverInfo})` : `${p.server}`;
}

/**
 * WHOIS as a few short lines:
 *
 *   alice is ~alice@example.org (Alice Liddell)
 *   alice is in @#honk #rust
 *   alice is on irc.example.org (Example network)
 *   alice has been idle 5 minutes
 *   alice is away: Gone fishing
 */
export function whoisLines(p: WhoisInfo): string[] {
  const lines: string[] = [];
  const who = p.nick;
  if (p.username || p.host) lines.push(`${who} is ${userText(p)}`);
  if (p.channels?.length) lines.push(`${who} is in ${p.channels.join(" ")}`);
  if (p.server) lines.push(`${who} is on ${serverText(p)}`);
  if (p.operator) lines.push(`${who} ${p.operator}`);
  if (p.details) lines.push(...p.details);
  if (p.idle !== undefined && p.idle > 0)
    lines.push(`${who} has been idle ${formatDuration(p.idle)}`);
  if (p.away) lines.push(`${who} is away: ${p.away}`);
  if (lines.length === 0) lines.push(`No details about ${who}.`);
  return lines;
}

/**
 * One more WHOIS line, from a numeric between 311 and 318 that has no field above.
 * `args` are its params after your nick, so `args[0]` is the nick:
 *
 *   330 alice alice :is logged in as               -> alice is logged in as alice
 *   671 alice :is using a secure connection        -> alice uses a secure connection
 *   338 alice ~a@192.0.2.1 192.0.2.1 :Actual ...   -> alice connects from ~a@192.0.2.1
 *   379 alice :is using modes +iwx                 -> alice is using modes +iwx
 */
export function whoisDetail(code: string, args: readonly string[]): string {
  const who = args[0] ?? "";
  const text = args.length > 1 ? (args.at(-1) ?? "") : "";
  switch (code) {
    case "330":
      if (args.length > 2) return `${who} is logged in as ${args[1]}`;
      break;
    case "671":
      return `${who} uses a secure connection`;
    case "276": {
      const fingerprint = text.split(" ").at(-1);
      if (fingerprint) return `${who}'s certificate fingerprint: ${fingerprint}`;
      break;
    }
    case "335":
      return `${who} is a bot`;
    case "307":
      return `${who} has identified for this nick`;
    case "338":
      // Solanum: "338 alice 192.0.2.1 :actually using host". InspIRCd and Ergo give
      // user@host and the IP.
      if (args.length > 2) return `${who} connects from ${realHost(args.slice(1, -1))}`;
      break;
    case "378": {
      // UnrealIRCd and InspIRCd: "378 alice :is connecting from *@host.example 192.0.2.1".
      const m = /^is connecting from (.+)$/i.exec(text.trim());
      if (m) return `${who} connects from ${realHost(m[1]!.split(" "))}`;
      break;
    }
  }
  return `${who} ${text}`.trim();
}

/** "*@192.0.2.1 192.0.2.1" -> "192.0.2.1": no unknown user, no address twice. */
function realHost(words: string[]): string {
  const kept: string[] = [];
  for (const word of words.filter(Boolean).map((w) => w.replace(/^\*@/, ""))) {
    if (!kept.some((k) => k === word || k.endsWith(`@${word}`))) kept.push(word);
  }
  return kept.join(" ");
}

/** One row of a WHO reply (352). */
export interface WhoRow {
  /** The channel the row is about, "*" for none. Its mode is in `prefix`. */
  channel: string;
  nick: string;
  username: string;
  host: string;
  realname: string;
  /** The highest channel mode, such as "@", or "". */
  prefix: string;
  away: boolean;
  operator: boolean;
  /** The flags have the BOT= letter of ISUPPORT (#378). */
  bot: boolean;
}

/**
 * A 352 as a WhoRow. `args` are its params after your nick, `symbols` the PREFIX
 * symbols, such as "@+", and `botFlag` the BOT= letter of ISUPPORT, "" for none:
 *
 *   #honk ~a fake.host fake.irc alice H@ :0 Alice  -> alice, @, here
 *   * ~b b.host fake.irc bob G* :2 Bob             -> bob, away, an IRC operator
 *   #honk ~ci ci.host fake.irc ci HB :0 CI bot     -> ci, here, a bot (with BOT=B)
 */
export function whoRow(args: readonly string[], symbols: string, botFlag = ""): WhoRow {
  const [channel = "", username = "", host = "", , nick = "", flags = "", last = ""] = args;
  // The last param is "<hopcount> <realname>".
  const space = last.indexOf(" ");
  const realname = space === -1 ? "" : last.slice(space + 1);
  return { channel, nick, username, host, realname, ...whoFlags(flags, symbols, botFlag) };
}

/**
 * The token honk puts in the WHO it sends after a join (see whoQuery). A 354 with
 * another token answers someone else's WHO, such as one sent with /raw.
 */
export const WHOX_TOKEN = "189";

/**
 * The WHO honk sends after it joins `channel`, to learn who is away and who is a bot.
 * With WHOX in ISUPPORT, it asks for the fields whoxRow reads, with WHOX_TOKEN:
 *
 *   whoQuery("#honk", true)  -> ["#honk", "%tcuhnfar,189"]
 *   whoQuery("#honk", false) -> ["#honk"]
 */
export function whoQuery(channel: string, whox: boolean): string[] {
  return whox ? [channel, `%tcuhnfar,${WHOX_TOKEN}`] : [channel];
}

/**
 * A 354 that answers whoQuery as a WhoRow, or undefined for one with another token.
 * `args` are its params after your nick: the fields of "%tcuhnfar" in that order.
 *
 *   189 #honk ~a fake.host alice G@ alice :Alice  -> alice, @, away
 */
export function whoxRow(args: readonly string[], symbols: string, botFlag = ""): WhoRow | undefined {
  const [token, channel = "", username = "", host = "", nick = "", flags = "", , realname = ""] = args;
  if (token !== WHOX_TOKEN) return undefined;
  return { channel, nick, username, host, realname, ...whoFlags(flags, symbols, botFlag) };
}

/**
 * The flags of a WHO row: H (here) or G (gone), then "*" for an IRC operator, then the
 * channel modes, all of them with multi-prefix, and the BOT= letter. The highest mode
 * shows, as in the user list.
 */
function whoFlags(flags: string, symbols: string, botFlag: string): Pick<WhoRow, "prefix" | "away" | "operator" | "bot"> {
  return {
    prefix: [...symbols].find((c) => flags.includes(c)) ?? "",
    away: flags.startsWith("G"),
    operator: flags.includes("*"),
    bot: botFlag !== "" && flags.includes(botFlag),
  };
}

/**
 * A WHO reply as one line per person, after a line that counts them:
 *
 *   #honk: 2 people
 *   @alice is ~a@fake.host (Alice Liddell)
 *   bob is ~b@b.host, away, an IRC operator
 */
export function whoLines(mask: string, rows: readonly WhoRow[]): string[] {
  if (rows.length === 0) return [`No one matches ${mask}.`];
  const lines = [`${mask}: ${rows.length} ${rows.length === 1 ? "person" : "people"}`];
  for (const r of rows) {
    const notes = [r.away && "away", r.operator && "an IRC operator"].filter(Boolean);
    // "/who alice": the server picks one of her channels for the row. Her mode there
    // would read as if she were an operator everywhere.
    const prefix = r.channel.toLowerCase() === mask.toLowerCase() ? r.prefix : "";
    lines.push([`${prefix}${r.nick} is ${userText(r)}`, ...notes].join(", "));
  }
  return lines;
}

/**
 * One time a WHOWAS reply names: a 314, with the 312 (the server, and often the time
 * they left as its info) and the 330 (the account they were logged in to) after it.
 */
export type WhowasEntry = Pick<WhoisInfo, "nick" | "username" | "host" | "realname" | "server" | "serverInfo"> & {
  account?: string;
};

/**
 * The entries of a WHOWAS reply, from its numerics as AskedReplies kept them: the
 * code, then the params after your nick. A 314 starts an entry, and the 312 and 330
 * after it add to it.
 *
 *   314 bob ~bob example.org * :Bob Smith      -> bob, ~bob, example.org, Bob Smith
 *   312 bob irc.libera.chat :Mon Dec 1 2025    -> on irc.libera.chat (Mon Dec 1 2025)
 *   330 bob bobby :was logged in as            -> logged in as bobby
 */
export function whowasEntries(replies: readonly (readonly string[])[]): WhowasEntry[] {
  const entries: WhowasEntry[] = [];
  for (const [code, nick = "", a = "", b = "", , realname = ""] of replies) {
    const last = entries.at(-1);
    if (code === "314") entries.push({ nick, username: a, host: b, realname });
    else if (code === "312" && last) Object.assign(last, { server: a, serverInfo: b });
    else if (code === "330" && last) last.account = a;
  }
  return entries;
}

/**
 * A WHOWAS reply as a line per entry, the newest first, as the server sends it:
 *
 *   bob was ~bob@example.org (Bob Smith) on irc.libera.chat (Mon Dec 1 10:00:00 2025)
 *   bob was logged in as bob
 */
export function whowasLines(nick: string, entries: readonly WhowasEntry[]): string[] {
  // As a 406 says it: some servers send only the 369.
  if (entries.length === 0) return [`The server has no record of ${nick}.`];
  const lines: string[] = [];
  for (const e of entries) {
    // The server's own time format, as honk shows times: see serverTime.
    const when = e.serverInfo && (serverTime(e.serverInfo) ?? e.serverInfo);
    lines.push(`${e.nick} was ${userText(e)}${e.server ? ` on ${serverText({ ...e, serverInfo: when })}` : ""}`);
    if (e.account) lines.push(`${e.nick} was logged in as ${e.account}`);
  }
  return lines;
}

/**
 * A NAMES reply as one line, in user list order:
 *
 *   #honk (3): @alice +bob carol
 */
export function namesLine(channel: string, users: readonly { prefix: string; nick: string }[]): string {
  if (users.length === 0) return `The server shows no one in ${channel}.`;
  return `${channel} (${users.length}): ${users.map((u) => u.prefix + u.nick).join(" ")}`;
}

/** What a FAIL for each command means, in front of the server's reason. */
const STANDARD_REPLY_PREFIX: Record<string, string> = {
  CHATHISTORY: "Could not load history",
  MARKREAD: "Could not save your read position",
  NICK: "Could not change nick",
  JOIN: "Could not join",
  REGISTER: "Could not register the account",
  VERIFY: "Could not verify the account",
  AUTHENTICATE: "Login failed",
  SETNAME: "Could not change your real name",
};

/**
 * A FAIL, WARN or NOTE standard reply (IRCv3), such as
 * "FAIL CHATHISTORY MESSAGE_ERROR #honk :Messages could not be retrieved".
 */
export function describeStandardReply(command: string, description: string): string {
  const prefix = STANDARD_REPLY_PREFIX[command.toUpperCase()];
  const reason = reasonOf(description.trim());
  if (prefix) return reason ? `${prefix}: ${reason}.` : `${prefix}.`;
  return reason ? `${reason}.` : `${command} failed.`;
}
