import { defaultNick, flagValues, type LoadedConfig, readReloadable, sameHost, serversFor, settingsOf } from "../config.ts";
import { isFileProblem, nothingChanged } from "../configValues.ts";
import { readSettingsFile, saveSettingInFile } from "../settingsFile.ts";
import { changedSettings, SETTING_KEYS, SETTINGS, settingsInEffect, type SettingsInEffect, type SettingKey, type SettingValues } from "../settings.ts";
import { hostPort, mergeChannels, resolvePort, type ConnectTarget } from "../connectTarget.ts";
import { type PreviewRoute, previewRoute } from "../images/previewRoute.ts";
import type {
  ActiveBuffer,
  BufferKind,
  BufferState,
  ChatMessage,
  DccSettings,
  MessageKind,
  ServerConfig,
  ServerState,
  StoreSnapshot,
  UpdateAnswer,
  UpdateNotice,
} from "../types.ts";
import {
  type Casemapping,
  ANY_CHANTYPES,
  bufferKindFor,
  casemappingOf,
  chantypesOf,
  isPersonal,
  viaServer,
  DEFAULT_CASEMAPPING,
  DEFAULT_CHANTYPES,
  mentionsHighlight,
  mentionsNick,
  nameKey,
  isChannelName,
  isDccName,
  isUserSender,
  parseCasemapping,
  routeLine,
  sameNick,
  STATUS_BUFFER,
} from "./names.ts";
import { systemClock } from "../clock.ts";
import { andList, type MentionEvent } from "../notify.ts";
import { Demo, demoServers } from "./demoMode.ts";
import { Commands, cutNote, notConnectedText } from "./slashCommands.ts";
import { pinByCommand, type PinKeep, type Pinning } from "./trust.ts";
import { joinOnEnterText, kickedText } from "./commands.ts";
import {
  backOnlineText,
  configRenameHint,
  hiddenHostText,
  killText,
  offlineText,
  selfJoinText,
  userModesReplyText,
  wallopsText,
} from "./eventText.ts";
import { userModesOf } from "./userModes.ts";
import { DmMonitor, type PresenceChange } from "./monitor.ts";
import { Chat, isMentionIn } from "./chat.ts";
import { AskedReplies } from "./askedReplies.ts";
import { AccountRegistrations } from "./accountRegistration.ts";
import { modeListLines, modeListReply, parseModeListEntry, type ModeListKind } from "./modeLists.ts";
import { CtcpQueries } from "./ctcpQueries.ts";
import { CtcpReplies, isCtcpToMe } from "./ctcpReplies.ts";
import { Dcc } from "./dcc/dcc.ts";
import type { DccTimeouts } from "./dcc/transfer.ts";
import {
  askBackfill,
  askBackfillTargets,
  askFill,
  History,
  type HistoryEdge,
  type HistoryRequest,
  historyFailTarget,
  labelOf,
  requestHistory,
  requestTargets,
  takeFailedHistoryRequest,
  takeHistoryRequest,
} from "./history.ts";
import { Membership, splitOf } from "./membership.ts";
import { Redactions } from "./redaction.ts";
import { Typing, isTypingState } from "./typing.ts";
import { ClientTagSender } from "./clientTags.ts";
import { type ChannelList, ChannelLists } from "./channelList.ts";
import type { ChannelListStore } from "./channelListStore.ts";
import { DELIVERY_TIMEOUT_MS } from "./delivery.ts";
import type { ChatKind } from "./echo.ts";
import { Outbox, splitForMultiline, splitForSend } from "./outbox.ts";
import { isSecureLine, type SavedSession, SecureDms } from "./secureDm.prototype.ts";
import { checkOpenSsh, fileTrust, githubListsKey, githubUserByName, packVouch, parseAuthorizedKey, sshSign, type Vouch, verifySshsig, vouchMessage } from "./githubVerify.prototype.ts";
import { type HonkKey, loadHonkKey } from "./honkKey.prototype.ts";
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import {
  dmTargets,
  targetsOf,
  isMissedLine,
  MISSED_MARGIN_MS,
  type MissedWindow,
  MISSED_TARGETS,
  type MissedTargetsPaging,
  type TargetsLine,
  nextTargetsFrom,
  TARGETS_BATCH_TYPES,
} from "./missed.ts";
import { NetworkWatcher } from "./netwatch.ts";
import { checkReplay, HistoryBatch, LOCAL_CLOCK_WINDOW_MS, sameLine } from "./replay.ts";
import { DEMO_START } from "./demo.ts";
import {
  connectedText,
  describeEnd,
  describeErrorReply,
  describeStandardReply,
  ERROR_NUMERICS,
  isErrorNumeric,
  isErrorKind,
  forgotText,
  networkText,
  rememberText,
  linkText,
  replyKind,
  namesLine,
  whoisDetail,
  whoisLines,
  whoLines,
  whoQuery,
  whoRow,
  whoxRow,
  whowasEntries,
  whowasLines,
  type Endpoint,
  type WhoisInfo,
  type WhoRow,
} from "./replies.ts";
import { type LineTags, lineTags, MAX_LINE_BYTES, timestampParam } from "./ircLine.ts";
import {
  isAfterMarker,
  isMarkedRead,
  isReadableLine,
  newestServerTime,
  parseMarkRead,
  READ_MARKER_CAP,
  ReadMarkerTracker,
  unreadAfter,
} from "./readMarker.ts";
import { describeEventError, describeLineError, neverThrow } from "./runtime.ts";
import {
  addBuffer,
  bufferKey,
  createBuffer,
  channelNames,
  dmNames,
  hasBadge,
  hasBuffer,
  makeMessage,
  MAX_MESSAGES,
  MAX_MESSAGES_WITH_HISTORY,
  mergeBuffers,
  placeLine,
  putBuffer,
  canCloseSoftly,
  isKicked,
  isOnline,
  removeBuffer,
  renameBuffer,
  updateLines,
  canPin,
} from "./buffers.ts";
import type { Log } from "../log/log.ts";
import type { LinkOnly, RememberedServer } from "../state.ts";
import { oneAtATime, runPasswordCommand } from "../passwordCommand.ts";
import { saveIgnoreToConfig, type SaveOutcome, savedServer, saveServerToConfig } from "../configServers.ts";
import { compileIgnoreList, type IgnoreMatcher, type IgnoreType, ignoreTypeOf, isIgnored } from "./ignore.ts";
import { LATEST_LIMIT } from "../log/logSync.ts";
import { answerOffline, endOffline, type LatestReply, startOffline } from "./offlineTimes.ts";
import { SCROLLBACK_LINES, storedMessages } from "../log/scrollback.ts";
import { isBefore, type LineCursor, type StoredLine } from "../log/storedLine.ts";
import { LogRecorder } from "./logRecorder.ts";
import { onConnectDelay, withNick } from "./onConnectLine.ts";
import { isPinned, movedPin, type Pin, pinIndex, renamedPin, restoredPins, withoutPin, withPin } from "./pins.ts";
import { sidebarOrder, sidebarRows } from "./sidebarRows.ts";
import {
  DEFAULT_STATUSMSG,
  batchOf,
  clampLimit,
  DEFAULT_CAPS,
  formatMessage,
  multilineBatches,
  type MultilineLimits,
  type MultilinePart,
  historyOf,
  linesOf,
  multilineMessage,
  MULTILINE_BATCH,
  nickOf,
  Session,
  type Batch,
  type IdentifySkipped,
  type Known,
  type ViewOf,
  type Line,
  type Message,
  type ProtocolEvent,
  type SessionOptions,
  type SessionState,
  type StsStore,
} from "./protocol/index.ts";
import { parseSource } from "./protocol/message.ts";
import { hideYourPasswords } from "./protocol/redact.ts";
import { socksProxy } from "./protocol/socks5.ts";
import { RenderGate } from "./renderGate.ts";
import { UserLists } from "./userList.ts";
import { type ChannelRenames, renamedName, withoutRename, withRename } from "./channelRenames.ts";
import { type MotdStore, motdHash, unchangedMotdText } from "./motd.ts";
import { command } from "./messageLines.ts";

/**
 * The parts `raw` goes out as without draft/multiline, as splitForSend cuts it, and
 * the text they come from. Spaces at the start and the end are kept, as in ASCII art
 * (#183). But spaces at the end that would go out as a message of their own are dropped.
 */
function messageParts(session: Session, buffer: string, raw: string): { text: string; parts: string[] | string } {
  const parts = splitForSend(session, buffer, "message", raw);
  if (typeof parts === "string" || parts.length < 2 || parts.at(-1)!.trim()) return { text: raw, parts };
  const text = raw.trimEnd();
  return { text, parts: splitForSend(session, buffer, "message", text) };
}

/** Why a paste of `lines` lines is refused, when it has more than `max`. */
function pasteTooLong(lines: number, max: number): string {
  return `The paste has ${lines} lines; at most ${max} are sent at once. Nothing was sent.`;
}

/**
 * A paste with more lines than this is refused, so a wrong paste can't flood a channel:
 * MAX_PASTE_LINES as plain lines, MAX_MULTILINE_PASTE_LINES in draft/multiline batches
 * (WeeChat asks before a paste of more than 100 lines).
 */
const MAX_PASTE_LINES = 10;
const MAX_MULTILINE_PASTE_LINES = 100;
/** The most Lines kept in the notices while there is no server. See IrcManager.addAppNotice. */
const MAX_NOTICES = 100;
/** Reports of a bug in honk per connection, in its handling of the server's lines (see onEvent). */
const MAX_BUG_REPORTS = 5;
/** The invites kept per server, newest first: a spammer's hundred invites must not fill the omnibox. */
const MAX_INVITES = 5;

/** Why honk ends an attempt whose lines got no PONG in time. See deliveryTimedOut. */
const LOOKS_DEAD = "the connection looks dead";

// Wake from sleep. Reconnects, backoff and the liveness PING are the Session's (src/irc/protocol/).
const WAKE_CHECK_INTERVAL_MS = 5_000;
const WAKE_JUMP_THRESHOLD_MS = 15_000;
/**
 * How long a /join waits for the server's JOIN before it no longer takes focus. Join
 * errors and forwards end the request early; this limit covers a server that never answers.
 */
const REQUESTED_JOIN_TTL_MS = 30_000;
/** A line older than this, by its server time, is playback: its host may be old. See UserLists.seen. */
const FRESH_HOST_MS = 60_000;

/** False for a line older than FRESH_HOST_MS by its server time: playback, whose nick may be someone else now. */
function isRecent(t: { time: number; timeFromServer: boolean }, now: number): boolean {
  return !(t.timeFromServer && now - t.time > FRESH_HOST_MS);
}
/**
 * Numerics that the protocol layer answers during login: a nick it retries or gives up
 * on, a wrong server password, a ban. The nick-retry event, or the end of the attempt,
 * says it in words instead.
 */
const LOGIN_NUMERICS = new Set(["432", "433", "436", "437", "464", "465"]);
/**
 * Numerics that refuse a NICK after login: invalid (432), in use (433), banned in a
 * channel (435, 447), collision (436), held (437), too fast (438). honk's own NICK to
 * take your nick back shows none of them (#469).
 */
const NICK_REFUSALS = new Set(["432", "433", "435", "436", "437", "438", "447"]);
/** For the NickServ method on a server that offers SASL (see hintSasl). */
const SASL_HINT =
  'This server supports SASL, which never sends your password to the nick NickServ. To use it, set "authMethod": "sasl" for this server in your config file (type /save first if the server is not in it yet).';
/** Why the NickServ method did not send your password (#513), as *status says it. */
const IDENTIFY_SKIPPED: Record<IdentifySkipped, string> = {
  "not-a-service":
    "NickServ does not show as a network service in WHOIS, so honk did not send your password: while services are down, anyone can take the nick. If you trust it, log in with /msg NickServ IDENTIFY.",
  "not-online": "NickServ is not online, so honk did not send your password. Services may be down: /connect again once they are back.",
  "no-reply": "The server did not answer honk's WHOIS NickServ, so honk did not send your password.",
};
/**
 * Replies honk has no words for and shows nothing for: a login sends them (001 to 004,
 * your ID, your server notice modes, the user counts, a SASL login that worked), or a
 * JOIN does (the channel's web page).
 */
const QUIET_NUMERICS: ReadonlySet<string> = new Set([
  "001", "002", "003", "004", "008", "042",
  "250", "251", "252", "253", "254", "255", "265", "266",
  "328", "903",
]);

interface ServerControl {
  manualDisconnect: boolean;
  /** The SASL hint for the NickServ method showed in this run (see hintSasl). */
  saslHinted: boolean;
  /** Called once at the next login: set for a server picked on the welcome screen. See runFromWelcome. */
  afterLogin?: () => void;
  /**
   * A server not from the config: "new" (added with /connect or --server) until its first
   * login, then "remembered", which honk saves (see rememberedServers, docs/adr/0006).
   * "link" (a link on the command line) is never saved: a web page can make the link.
   */
  added?: "new" | "remembered" | "link";
  /** A link opened this remembered server: what it changed, which honk does not save (see addServer). */
  linkOnly?: LinkOnly;
  /** Turned off with /disconnect, so it comes back disconnected. Quitting honk does not set it. */
  stayOff: boolean;
  /** The nick this login asked for, once the server refused it and honk tried another. */
  nickRefused?: string;
  /** Your real name as the last SETNAME for you on this login said (see onSetname). */
  realname?: string;
  /** This login reached the Session's "ready": the welcome burst is over. */
  ready: boolean;
  fatalError: boolean;
  registered: boolean;
  /** The socket of the current attempt is open: it reached "registering". */
  linkUp: boolean;
  /** When this connection last received anything from the server (local clock, ms). */
  lastHeardAt?: number;
  /** The server time of the newest live line on this connection, in ms. See logSync.ts. */
  newestServerTime?: number;
  /**
   * Set when a registered connection is lost, or at the start from the Log's Sync
   * marker. See missed.ts.
   */
  missed?: MissedWindow;
  /** True once this connection asked who wrote to you while it was down (TARGETS). */
  targetsAsked: boolean;
  /** The TARGETS pages for the DMs you missed, while their reply is coming. */
  missedTargets?: MissedTargetsPaging;
  /** Missed mentions found in history, waiting to be reported as one batch. */
  missedMentions: MentionEvent[];
  missedTimer: ReturnType<typeof setTimeout> | null;
  /** The /delay of the onConnect list (#363), until the lines after it run. */
  onConnectTimer?: ReturnType<typeof setTimeout>;
  /** Lowercase nicks whose WHOIS reply is arriving (311 to 318): their "is away" goes in the WHOIS lines. */
  pendingWhois: Set<string>;
  /** The replies you asked for (/topic, /who, /raw MODE #honk...), by channel or nick (nameKey). */
  asked: AskedReplies;
  /** The rows (352) of the WHO reply arriving, until its 315. */
  whoRows: WhoRow[];
  /**
   * Channels (by nameKey) you /cycle, until the server answers the JOIN: their PART
   * keeps the buffer open, and a refused JOIN marks it as left. The key is in joinKeys.
   */
  cycling: Set<string>;
  /**
   * Channels (by nameKey) you joined with /join, from their JOIN to their 366, so the
   * topic that comes with the JOIN shows. A Bouncer's or a reconnect's join keeps it
   * in the header only.
   */
  topicOnJoin: Set<string>;
  /** The /history requests waiting for their batch (or FAIL), oldest first. */
  historyRequests: HistoryRequest[];
  /** Where the last History batch of each Buffer (by nameKey) reached back to. See askOlder. */
  historyEdges: Map<string, HistoryEdge>;
  /**
   * The away text last shown, by nick (see nameKey) and then by buffer, so a DM says
   * "is away" once, not per message.
   */
  awayShown: Map<string, Map<string, string>>;
  /**
   * True once a FAIL MARKREAD was shown on this connection. honk sends MARKREAD on its
   * own about once a second, so a server that keeps refusing it would flood *status.
   */
  markReadFailShown: boolean;
  /**
   * True from a /join 0 until your next JOIN: each PART of yours that the server sends
   * marks that channel left, as /part does. See leaveAll.
   */
  leavingAll: boolean;
  /**
   * The casemapping that the name keys above (whois, away texts, /history requests),
   * and the read markers in ReadMarkerTracker, were made with. See settleCasemapping.
   */
  keyCasemapping: Casemapping;
  /** True once the server was first ready this run. See reloadEarlyBuffers. */
  wasReady: boolean;
  /**
   * The Buffers made before the first registration, such as the DMs open when honk
   * quit. A bouncer's replayed JOINs come after it, when the Log knows the Network.
   */
  earlyBuffers: string[];
  /** WHOIS replies being collected, from 311 to 318, by nameKey. */
  whois: Map<string, WhoisInfo>;
  /** MOTD lines being collected, from 375 to 376. */
  motd: string[];
  /** True after /motd, until its 376 or 422: the whole MOTD shows, even an unchanged one. */
  motdAsked: boolean;
  /** The text of your last /away, "" to come back, until its 305 or 306. */
  awayAsked?: string;
  /**
   * Channels you closed in this run, by nameKey, with their names. A reconnect joins
   * the config's channels again, but not these, and a Bouncer's replay of one is
   * parted. A /join of one, or a JOIN the server makes for you, ends that.
   */
  left: Map<string, string>;
  /**
   * Keys honk joins with, by nameKey, for channels it is not in yet: the key of a
   * channel you were kicked from, for a /join back, or the key in an irc:// link
   * (#319), with the channel's name, to key it again when the casemapping changes.
   * Only for this run: a key is never saved. Once in, the Session keeps it.
   */
  joinKeys: Map<string, { name: string; key: string }>;
}

/** A server closed in this run (see closeServer): what reopenServer and the next start need. */
interface ClosedServer {
  config: ServerConfig;
  dms: string[];
  added?: ServerControl["added"];
  /** /close forgot it (a remembered server): nothing of it is saved. */
  forgotten: boolean;
  stayOff: boolean;
}

function createControl(): ServerControl {
  return {
    manualDisconnect: false,
    saslHinted: false,
    stayOff: false,
    fatalError: false,
    registered: false,
    ready: false,
    linkUp: false,
    missedMentions: [],
    missedTimer: null,
    targetsAsked: false,
    pendingWhois: new Set(),
    asked: new AskedReplies(),
    whoRows: [],
    cycling: new Set(),
    topicOnJoin: new Set(),
    historyRequests: [],
    historyEdges: new Map(),
    awayShown: new Map(),
    markReadFailShown: false,
    leavingAll: false,
    keyCasemapping: DEFAULT_CASEMAPPING,
    wasReady: false,
    earlyBuffers: [],
    whois: new Map(),
    motd: [],
    motdAsked: false,
    left: new Map(),
    joinKeys: new Map(),
  };
}


/** One Session per Server, made from the config it was made with. */
interface Connection {
  readonly session: Session;
  /** The config the Session was made with, and the login useLogin gave it. */
  config: ServerConfig;
  /** The "proxy" URL the Session was made with: the server's own, else the top-level one (#377). */
  readonly proxy: string | undefined;
  /** The host of that proxy, such as "127.0.0.1": the error texts name the ssh -D case by it (#475). */
  readonly proxyHost: string | undefined;
  readonly users: UserLists;
  readonly unsubscribe: () => void;
  /** True once this Session joined the config's channels, on its first `ready`. */
  joined: boolean;
  /** The bugs shown in *status for this attempt, by key. See MAX_BUG_REPORTS. */
  reported: Set<string>;
  reportedTooLong: boolean;
  /** The port of the current attempt. An STS upgrade moves it off the config's port. */
  port?: number;
  /** "TLS", "no TLS" or why, for the current attempt (see tlsLabel). */
  how?: string;
  /** This connection's 005 named its Network, and *status said so. */
  networkSaid?: boolean;
  /** MONITOR for the nicks of open DMs, and for your own nick to take back (`self`). See monitor.ts. */
  readonly monitor: DmMonitor;
  /** At this login the server refused the configured nick as taken (433, 436, 437). */
  nickTaken?: string;
  /** honk sent NICK to take `monitor.self` back (#469), and its answer has not come. */
  regainAsked?: boolean;
}

/** "TLS", "no TLS", or why a config without TLS connects with it. */
function tlsLabel(st: { tls: boolean; tlsFromSts: boolean }): string {
  if (st.tlsFromSts) return "TLS: the server asked for it on an earlier connection";
  return st.tls ? "TLS" : "no TLS";
}

/**
 * A parsed line as text, for a bug report, close to how the server sent it: the last
 * param always with ":". "@time=... :srv NOTICE goose :hi"
 */
function lineText(msg: Message): string {
  const tags = msg.tags.size > 0 ? `${formatMessage("X", [], msg.tags).slice(0, -2)} ` : "";
  const source = msg.source === undefined ? "" : `:${msg.source} `;
  const params = msg.params.map((p, i) => (i === msg.params.length - 1 ? `:${p}` : p));
  return `${tags}${source}${[msg.command, ...params].join(" ")}`;
}

/**
 * History for all channels arrives in separate batches after the rejoin. Wait this long
 * after the last missed mention before reporting them, so they go out as one summary.
 */
const MISSED_REPORT_DELAY_MS = 3_000;

/** The start of every joinKey on a server. */
function joinPrefix(serverId: string): string {
  return `${serverId}\n`;
}

/** A /join request's key: the server and the channel's key (see nameKey). */
function joinKey(serverId: string, channelKey: string): string {
  return joinPrefix(serverId) + channelKey;
}

/**
 * Asks for each DM's read marker and its newest History, from `anchor` ("*" or a
 * timestamp=). A DM has no JOIN to bring its marker, so honk asks (with
 * draft/read-marker). The server answers before the History, so a line you read on
 * another client isn't counted as missed. The Log asks for the rest. See logSync.ts.
 */
function askDmHistory(session: Session, nicks: readonly string[], anchor: string): void {
  const limit = clampLimit(LATEST_LIMIT, session.chathistoryLimit);
  for (const nick of nicks) {
    session.markRead(nick);
    requestHistory(session, "LATEST", nick, anchor, limit);
  }
}

/**
 * Where a Buffer's oldest Line stands among the Log's Lines, for "older than the Buffer".
 * A Line not from the Log sorts after the Log's Lines of its millisecond.
 */
function oldestCursor(messages: readonly ChatMessage[]): LineCursor | undefined {
  const oldest = messages[0];
  return oldest && { time: oldest.timestamp, id: oldest.logId ?? Number.MAX_SAFE_INTEGER };
}

/**
 * A server you added is remembered at its first login unless it has a password: honk
 * never saves one (docs/adr/0006), so it could not log in the same way next time.
 */
function rememberable(config: ServerConfig): boolean {
  return !config.password && !config.serverPassword;
}

/** How a pin set by a command is kept on a server, by whether you added it (see trust.ts). */
function pinKeep(added: ServerControl["added"], config: ServerConfig): PinKeep {
  if (added === "remembered") return "remembered";
  if (added === "new") return rememberable(config) ? "at-login" : "save";
  if (added === "link") return "save";
  return "config";
}

/**
 * Gives a server a new config, and what the sidebar shows from it. The Session keeps the
 * old one until the next connect (see connectServer). Not the nick: a connected server's
 * is the one the network knows, such as goose_.
 */
function setConfig(server: ServerState, config: ServerConfig): void {
  // Another host or port may be no Bouncer at all: the next connection says.
  if (!sameHost(server.config.host, config.host) || server.config.port !== config.port) server.bouncer = undefined;
  server.config = config;
  server.name = server.networkName || config.name || config.host;
  server.tls = resolvePort(config).tls;
}

/** Stops what is left of a server's onConnect list, waiting for a /delay (#363). */
function stopOnConnect(ctrl: { onConnectTimer?: ReturnType<typeof setTimeout> }): void {
  clearTimeout(ctrl.onConnectTimer);
  ctrl.onConnectTimer = undefined;
}

/**
 * What a Session takes from a server's config, but the port and TLS, which may come from
 * an STS policy (see endpoint). A change in it needs a new connection; the rest of the
 * config (name, channels, ignore...) honk reads as it goes. altNicks is not here: the
 * Session reads it at each login (see openConnection), so a new list needs no reconnect (#445).
 */
function sessionLogin(cfg: ServerConfig) {
  return {
    host: cfg.host,
    nick: cfg.nick,
    username: cfg.username ?? cfg.nick,
    // An empty realname would make USER fail with 461 (#183).
    realname: cfg.realname || cfg.nick,
    ...(cfg.password !== undefined ? { password: cfg.password } : {}),
    ...(cfg.serverPassword !== undefined ? { serverPassword: cfg.serverPassword } : {}),
    // A password next to the command came from --password or /register: it wins.
    // saslExternal sends no password, so honk does not ask for one.
    ...(cfg.passwordCommand && cfg.password === undefined && cfg.authMethod !== "saslExternal"
      ? { passwordCommand: cfg.passwordCommand }
      : {}),
    ...(cfg.serverPasswordCommand ? { serverPasswordCommand: cfg.serverPasswordCommand } : {}),
    ...(cfg.authMethod !== undefined ? { authMethod: cfg.authMethod } : {}),
    ...(cfg.allowPlaintextPassword ? { allowPlaintextPassword: true } : {}),
    ...(cfg.tlsFingerprint ? { fingerprint: cfg.tlsFingerprint } : {}),
    ...(cfg.tlsServerName ? { servername: cfg.tlsServerName } : {}),
    ...cfg.clientCert,
  };
}

/**
 * Whether a server with config `b` needs a new Session, after `a`. Hosts in any case,
 * ports by their defaults. The proxy is not here: see IrcManager.proxyMoved.
 */
export function needsReconnect(a: ServerConfig, b: ServerConfig): boolean {
  const view = (c: ServerConfig) => ({ ...sessionLogin(c), host: c.host.toLowerCase(), ...resolvePort(c) });
  return !Bun.deepEquals(view(a), view(b));
}

/**
 * What the Client's part of /reload did, which it hands to reloadConfig, so /reload
 * says one line for both:
 *
 *   { applied: ["theme"], later: ["title"], notes: ["changed the keys"] }
 */
export interface ClientReload {
  /** The changed settings the Client applied, those whose scope is "client". */
  applied: SettingKey[];
  /** The changed settings that wait for the next start. */
  later: SettingKey[];
  /** Other changes to say, such as "changed the keys". */
  notes: string[];
}

/** A /reload with nothing from the Client, as a test of the Core alone runs it. */
export const NO_CLIENT_CHANGES: ClientReload = { applied: [], later: [], notes: [] };

/** What /reload did: the lines to show, and whether it read the file. */
export interface ReloadResult {
  /** False when honk can't use the file: then nothing changed. */
  ok: boolean;
  lines: { text: string; kind: MessageKind }[];
}

export class IrcManager {
  /** Runs the password commands of all servers one at a time: one YubiKey touch at a time (#429). */
  private passwordCommands = oneAtATime();
  /** The Session of each Server that has connected, with what honk keeps beside it. */
  private conns = new Map<string, Connection>();
  private servers = new Map<string, ServerState>();
  private controls = new Map<string, ServerControl>();
  private serverOrder: string[] = [];
  private active: ActiveBuffer | null = null;
  /**
   * The channel that was on screen when honk quit (see restoreActive), while honk waits
   * for it to join. It ends when the focus moves, the join fails, or its server closes.
   */
  private reopen: ActiveBuffer | null = null;
  /** The focus moved in this run (setActive), so `active` is not just the first *status. */
  private activeChosen = false;
  private listeners = new Set<() => void>();
  private mentionListeners = new Set<(event: MentionEvent) => void>();
  private missedListeners = new Set<(events: MentionEvent[]) => void>();
  /** Moves your read marker for the buffer on screen. See readMarker.ts. */
  private readonly readMarkerTracker: ReadMarkerTracker;
  /** Your lines on their way out: sent, then confirmed or failed. See outbox.ts. */
  private outbox = new Outbox({
    server: (serverId) => this.servers.get(serverId),
    show: (serverId, buffer, message) => void this.pushMessage(serverId, buffer, message),
    logDelivered: (serverId, lines) => this.logRecorder?.delivered(serverId, lines),
    logEchoed: (serverId, bufferName, messageId) => this.logRecorder?.echoed(serverId, bufferName, messageId),
    timedOut: (serverId) => this.deliveryTimedOut(serverId),
    emit: () => this.emit(),
  });
  /** Deleted Lines (REDACT), on screen and in the Log. See redaction.ts. */
  private redactions = new Redactions({
    server: (serverId) => this.servers.get(serverId),
    bufferKey: (serverId, name) => this.bufferKey(serverId, name),
    log: (serverId, line) => this.logRecorder?.redact(serverId, line),
    emit: () => this.emit(),
  });
  /** Who is typing in each Buffer, and your own typing notices. See typing.ts. */
  private readonly typing: Typing;
  /** Your client-only tags, such as typing notices, and the server's answers. See clientTags.ts. */
  private readonly clientTags = new ClientTagSender(
    (serverId, target, tags) => this.liveSession(serverId)?.send("TAGMSG", [target], { tags, lane: "background" }) ?? false,
  );
  /** The channel list of each Server, from LIST, for the Channel list picker. See channelList.ts. */
  private readonly channelLists: ChannelLists;
  /** JOIN, PART, QUIT, KICK, NICK, MODE, the topic and NAMES. See membership.ts. */
  private membership = new Membership({
    server: (serverId) => this.servers.get(serverId),
    show: (serverId, buffer, message) => this.showUnlessIgnored(serverId, buffer, message),
    log: (serverId, buffer, tags, v) => this.logRecorder?.event(serverId, buffer, tags, v),
    openBuffer: (serverId, name, kind) => this.ensureBuffer(serverId, name, kind),
    closeBuffer: (serverId, name) => {
      if (this.getControl(serverId).leavingAll) this.markLeft(serverId, name);
      this.removeBuffer(serverId, name);
    },
    cycling: (serverId, channel) => this.getControl(serverId).cycling.has(this.key(serverId, channel)),
    kicked: (serverId, channel, key) => this.onKicked(serverId, channel, key),
    renameBuffer: (serverId, from, to) => this.renameBuffer(serverId, from, to),
    mergeBuffer: (serverId, from, into) => this.mergeBuffer(serverId, from, into),
    renameChannel: (serverId, from, to) => this.onChannelRenamed(serverId, from, to),
    ownJoin: (serverId, channel, buf, tags, replayed) => this.onOwnJoin(serverId, channel, buf, tags, replayed),
    emit: () => this.emit(),
  });
  /** PROTOTYPE e2e: encrypted DMs. See secureDm.prototype.ts. */
  private secure = new SecureDms({
    sendRaw: (serverId, peer, text) => this.liveSession(serverId)?.send("PRIVMSG", [peer, text]) ?? false,
    room: (serverId, peer) => this.liveSession(serverId)?.room("PRIVMSG", peer) ?? 400,
    showChat: (serverId, peer, kind, text, self) => {
      const server = this.servers.get(serverId);
      const from = self ? (server?.nick ?? "") : peer;
      this.pushMessage(serverId, peer, makeMessage(kind, text, { from, isSelf: self, isMention: !self, isHistory: false, encrypted: true }));
      this.emit();
    },
    note: (serverId, peer, text, kind = "system") => {
      this.pushMessage(serverId, peer, makeMessage(kind, text, { secureNote: true }));
      this.emit();
    },
    fold: (serverId, nick) => this.key(serverId, nick),
    me: (serverId) => this.servers.get(serverId)?.nick ?? "",
    save: (entries) => this.secureStore?.save(entries),
  });
  /** PROTOTYPE e2e: where the DMs that must stay encrypted are kept. See useSecureStore. */
  private secureStore?: { save(entries: SavedSession[]): void };
  /** PRIVMSG, actions and NOTICE as they arrive. See chat.ts. */
  private chat = new Chat({
    server: (serverId) => this.servers.get(serverId),
    show: (serverId, buffer, message) => this.showUnlessIgnored(serverId, buffer, message),
    log: (serverId, buffer, input) => this.logRecorder?.chat(serverId, buffer, input),
    renameBuffer: (serverId, from, to) => this.renameBuffer(serverId, from, to),
    spoke: (serverId, nick) => this.forgetAwayShown(serverId, nick),
    takeEcho: (serverId, target, part, tags) => this.outbox.echo(serverId, target, part, tags),
    statusmsg: (serverId) => this.statusmsgOf(serverId),
    isBot: (serverId, nick) => this.conns.get(serverId)?.users.isBot(nick) === true,
    isMentionIn: (serverId, target, text) => this.isMentionIn(serverId, target, text),
  });

  /**
   * Each "ignore" list, compiled for the casemapping it was compiled with. setIgnoreList
   * always puts in a new list, so a changed list is never found here. See ignoreList.
   */
  private readonly ignoreMatchers = new WeakMap<readonly string[], { mapping: Casemapping; matchers: IgnoreMatcher[] }>();
  /**
   * True while Chat or Membership handles a line of someone you ignore (#361): they
   * still write it to the Log, but showUnlessIgnored keeps it off the screen, so it is
   * never unread, a Mention or a notification, and opens no Buffer.
   */
  private hidingLine = false;

  /**
   * The settings of the config file, as the Core last read them. Only those whose scope
   * is "core" count here: the Client keeps the others (see clientSettings.ts).
   */
  private settings: SettingValues;
  /**
   * The same settings with each default filled in, as honk uses them, such as
   * `inEffect.highlights` (words that are a Mention on every server, #362) or
   * `inEffect.proxy` (the top-level proxy, for each server without its own, #377).
   */
  private inEffect: SettingsInEffect;

  /**
   * False for a bot's line with countBotUnread false: it adds nothing to the unread
   * count, though a Mention in it still marks the row (#378).
   */
  private countsInUnread(message: ChatMessage): boolean {
    return this.inEffect.countBotUnread || !message.bot;
  }

  /** Answers CTCP VERSION, CLIENTINFO, PING and TIME. See ctcpReplies.ts. */
  private readonly ctcpReplies: CtcpReplies;
  /** The CTCP queries of /ctcp and /ping, and the replies to show. See ctcpQueries.ts. */
  private readonly ctcpQueries = new CtcpQueries({
    show: (serverId, text, asked) =>
      void this.pushMessage(serverId, asked ? this.replyTarget(serverId) : STATUS_BUFFER, makeMessage("system", text)),
  });

  /** /register and /verify, and the server's answers. See accountRegistration.ts. */
  private readonly accountRegistrations = new AccountRegistrations({
    show: (serverId, text) => this.showReply(serverId, [text]),
    login: (serverId, account, password) => this.useLogin(serverId, account, password),
    fold: (serverId, name) => this.key(serverId, name),
  });
  /** DCC offers, and the files and chats you accept. Off by default. See dcc/dcc.ts. */
  private readonly dcc: Dcc;

  /** History batches: their Lines go to the screen and the Log. See history.ts. */
  private history = new History({
    server: (serverId) => this.servers.get(serverId),
    show: (serverId, buffer, message, replays, beforeLineId) =>
      this.pushMessage(serverId, buffer, message, replays, beforeLineId),
    redact: (serverId, line) => this.redactions.redact(serverId, line),
    log: (serverId, target, request) => this.logRecorder?.history(serverId, target, request),
    pending: (serverId) => this.getControl(serverId).historyRequests,
    latestCame: (serverId, target, reply) => this.noteOfflineFill(serverId, target, reply),
    edges: (serverId) => this.getControl(serverId).historyEdges,
    ignored: (serverId, source, type) => this.ignores(serverId, source, type),
  });
  /** Notices Wi-Fi going off and on, or a move to another network. See netwatch.ts. */
  private netWatcher = new NetworkWatcher({
    onChange: (online) => this.handleNetworkChange(online),
  });
  private snapshot: StoreSnapshot = { servers: [], active: null, pins: [], update: null, notices: [] };
  /** The Lines from honk while there is no server. Replaced, never changed: the snapshot shares it. See addAppNotice. */
  private notices: ChatMessage[] = [];
  private update: UpdateNotice | null = null;
  private wakeInterval: ReturnType<typeof setInterval> | null = null;
  /** Channels the user asked to /join, with when the request expires. The join switches to them. See joinKey. */
  private requestedJoins = new Map<string, number>();
  /**
   * The Pinned buffers, in their order (see pins.ts). Also those of a server closed in
   * this run, which the sidebar hides until it reopens, and which honk still saves.
   */
  private pins: Pin[] = [];
  /** The config file /save writes (see saveServer). */
  private readonly configPath: string | undefined;
  /** Asks GitHub for the latest release, for /update. See askForUpdate in updateCheck.ts. */
  private readonly askForUpdate: ((proxied: boolean) => Promise<UpdateAnswer>) | undefined;
  /** True while /update waits for GitHub. */
  private checkingForUpdate = false;
  private readonly startArgs: readonly string[];
  /** The servers closed in this run, by id: their config and open DMs. See reopenServer. */
  private closedServers = new Map<string, ClosedServer>();
  /**
   * The servers whose `tlsFingerprint` came from /trust or /connect -fingerprint, in this
   * run or (for a remembered server) from state.json, not from the config file, so
   * another command may change it. See trust.ts.
   */
  private pinnedByCommand = new Set<string>();
  /**
   * The servers whose login came from /register or /verify in this run, which /save
   * then writes over the file's, also in an entry the file already has (see loginKeys).
   */
  private loginByCommand = new Set<string>();
  /**
   * Server id -> the channels the server renamed, so the config's old names join the
   * new ones (see channelRenames.ts). honk saves them. A closed server keeps its own.
   */
  private channelRenames = new Map<string, ChannelRenames>();
  private lastWakeTick = Date.now();
  /** Writes Lines to the Log, if honk keeps one. See logRecorder.ts. */
  private readonly logRecorder: LogRecorder | undefined;
  /** The Log that Buffers load their scrollback from. See src/log/scrollback.ts. */
  private readonly log: Log | undefined;

  /** Session options that tests set, such as an extra CA, or `rate: false`. */
  private readonly protocol: Partial<SessionOptions>;

  /** The STS policies servers gave, kept across restarts (#158). None keeps them only per Session. */
  private readonly sts: StsStore | undefined;
  private readonly motds: MotdStore | undefined;

  /**
   * `markReadDelayMs`: see MARK_READ_DELAY_MS in readMarker.ts. Tests pass a shorter one.
   * `log`: the Log to write Lines to; none keeps no Log.
   * `backfillAfterMs`: see START_AFTER_MS in backfill.ts. Tests pass 0.
   * `sts`: where STS policies are kept; see sts.ts.
   * `channelListStore`: where Channel lists are kept between runs; none keeps them in
   * memory only. See channelListStore.ts.
   * `protocol`: options for each Session, for tests. Real use keeps the defaults,
   * pacing included.
   */
  constructor(
    options: {
      markReadDelayMs?: number;
      log?: Log;
      backfillAfterMs?: number;
      sts?: StsStore;
      channelListStore?: ChannelListStore;
      motds?: MotdStore;
      protocol?: Partial<SessionOptions>;
      /** The "dcc" settings of the config; none keeps DCC off. */
      dcc?: DccSettings;
      /** Shorter DCC timeouts, for tests. */
      dccTimeouts?: DccTimeouts;
      /** The config file /save writes: the one honk read, or the default path. */
      configPath?: string;
      /** honk's command line, which /reload applies to the file again, as the start did. */
      startArgs?: readonly string[];
      /**
       * The settings of the config file at the start. The manager applies those whose
       * scope is "core", and /reload compares the file with them. Left out, each is its
       * default.
       */
      settings?: SettingValues;
      /**
       * /update asks GitHub for the latest release with it. `proxied`: a proxy is set,
       * and the check would not go through it. Left out, /update says honk cannot check.
       */
      askForUpdate?: (proxied: boolean) => Promise<UpdateAnswer>;
    } = {},
  ) {
    this.configPath = options.configPath;
    this.startArgs = options.startArgs ?? [];
    this.askForUpdate = options.askForUpdate;
    this.settings = { ...options.settings };
    this.inEffect = settingsInEffect(this.settings);
    this.typing = new Typing(
      {
        server: (serverId) => this.servers.get(serverId),
        canSend: (serverId) => this.inEffect.sendTyping && this.tagGoesThrough(serverId, "typing"),
        send: (serverId, target, state) =>
          this.clientTags.send(serverId, target, { "+typing": state }, () => this.typing.refused(serverId, target)),
        emit: () => this.emit(),
      },
      systemClock,
    );
    this.channelLists = new ChannelLists(
      {
        sendList: (serverId, args) => void this.liveSession(serverId)?.send("LIST", [...args]),
        elist: (serverId) => this.conns.get(serverId)?.session.isupport.get("ELIST"),
        network: (serverId) => this.conns.get(serverId)?.session.isupport.get("NETWORK"),
        emit: () => this.emit(),
      },
      undefined,
      options.channelListStore,
    );
    this.ctcpReplies = new CtcpReplies({
      notice: (serverId, nick, text) => this.ctcpNotice(serverId, nick, text),
      time: () => this.inEffect.ctcpTime,
    });
    this.dcc = new Dcc(
      {
        show: (serverId, text, kind) =>
          kind === "system"
            ? this.showReply(serverId, [text])
            : void this.pushMessage(serverId, this.replyTarget(serverId), makeMessage(kind, text)),
        openChat: (serverId, nick) => this.openDccChat(serverId, nick),
        chatLine: (serverId, buffer, from, text, action) =>
          // Every line of the peer is for you, as in a DM: it notifies. An ignore does not
          // hide it: /ignore is about lines through the server, and you accepted this
          // connection yourself. An offer from someone you ignore never gets this far.
          void this.pushMessage(serverId, buffer, makeMessage(action ? "action" : "message", text, { from, dcc: true, isMention: true })),
        chatNote: (serverId, buffer, text) => void this.pushMessage(serverId, buffer, makeMessage("system", text)),
        sendCtcp: (serverId, nick, text) => this.liveSession(serverId)?.send("PRIVMSG", [nick, `\x01${text}\x01`]) ?? false,
        sendCtcpReply: (serverId, nick, text) => this.ctcpNotice(serverId, nick, `\x01${text}\x01`),
        localAddress: (serverId) => this.liveSession(serverId)?.localAddress,
        hostOf: (serverId, nick) => this.conns.get(serverId)?.users.hostOf(nick),
        sameNick: (serverId, a, b) => this.key(serverId, a) === this.key(serverId, b),
      },
      options.dcc,
      options.dccTimeouts,
    );
    this.log = options.log;
    this.sts = options.sts;
    this.motds = options.motds;
    this.protocol = options.protocol ?? {};
    this.logRecorder = options.log && this.createLogRecorder(options.log, options.backfillAfterMs);
    this.readMarkerTracker = new ReadMarkerTracker(
      {
        onScreen: () => this.active,
        newestTime: (serverId, bufferName) => this.markReadTime(serverId, bufferName),
        send: (serverId, bufferName, time) => {
          this.conns.get(serverId)?.session.markRead(bufferName, time);
        },
        casemapping: (serverId) => this.casemapping(serverId),
        markedRead: (serverId, bufferName) => this.markedRead(serverId, bufferName),
      },
      { delayMs: options.markReadDelayMs },
    );
    this.startWakeWatcher();
    this.netWatcher.start();
  }

  private startWakeWatcher(): void {
    if (this.wakeInterval) return;
    this.lastWakeTick = Date.now();
    this.wakeInterval = setInterval(() => {
      const now = Date.now();
      const elapsed = now - this.lastWakeTick;
      this.lastWakeTick = now;
      if (elapsed > WAKE_JUMP_THRESHOLD_MS) {
        this.handleSystemWake();
      }
      this.logRecorder?.tick(this.serverOrder);
    }, WAKE_CHECK_INTERVAL_MS);
  }

  private handleSystemWake(): void {
    for (const id of this.serverOrder) {
      const server = this.servers.get(id);
      const ctrl = this.controls.get(id);
      if (!server || !ctrl || !server.config.host) continue;
      if (ctrl.manualDisconnect || ctrl.fatalError) continue;
      if (
        server.status === "connected" ||
        server.status === "connecting" ||
        server.status === "reconnecting"
      ) {
        this.pushMessage(
          id,
          STATUS_BUFFER,
          makeMessage("system", "The computer woke from sleep. Reconnecting..."),
        );
        void this.connectServer(id, { readPasswords: false });
      }
    }
  }

  /**
   * The computer's addresses changed. A server waiting to retry tries now, instead of
   * after its backoff (up to a minute). A connected server gets a PING: if the change
   * killed its connection, the PING times out and honk reconnects. honk doesn't drop
   * the connection outright, because one to this machine (a local bouncer) still works.
   */
  private handleNetworkChange(online: boolean): void {
    for (const id of this.serverOrder) {
      const server = this.servers.get(id);
      const ctrl = this.controls.get(id);
      if (!server || !ctrl || !server.config.host) continue;
      if (ctrl.manualDisconnect || ctrl.fatalError) continue;
      if (server.status === "reconnecting" && online) {
        this.pushMessage(
          id,
          STATUS_BUFFER,
          makeMessage("system", "The network changed. Reconnecting now..."),
        );
        void this.connectServer(id, { readPasswords: false });
      } else if (server.status === "connected") {
        const session = this.liveSession(id);
        if (session) this.outbox.probe(id, session);
      }
    }
  }

  private getControl(serverId: string): ServerControl {
    let ctrl = this.controls.get(serverId);
    if (!ctrl) {
      ctrl = createControl();
      this.controls.set(serverId, ctrl);
    }
    return ctrl;
  }

  /** The server's casemapping, which decides which names are the same. See nameKey. */
  private casemapping(serverId: string): Casemapping {
    return casemappingOf(this.servers.get(serverId));
  }

  /** The server's CHANTYPES, which decide which names are channels. See isChannelName. */
  private chantypes(serverId: string): string {
    return chantypesOf(this.servers.get(serverId));
  }

  /** Your highlight words on a server: the top-level ones, then the server's own (#362). */
  private highlightsOf(serverId: string): readonly string[] {
    const own = this.servers.get(serverId)?.config.highlights;
    return own ? [...this.inEffect.highlights, ...own] : this.inEffect.highlights;
  }

  /**
   * The ignore list of a server, compiled once for each list and casemapping: CASEMAPPING
   * can come after the list was first used. See ignore.ts.
   */
  private ignoreList(serverId: string): IgnoreMatcher[] {
    const list = this.servers.get(serverId)?.config.ignore;
    if (!list?.length) return [];
    const mapping = this.casemapping(serverId);
    const cached = this.ignoreMatchers.get(list);
    if (cached?.mapping === mapping) return cached.matchers;
    const matchers = compileIgnoreList(list, mapping);
    this.ignoreMatchers.set(list, { mapping, matchers });
    return matchers;
  }

  /**
   * True if a line of `type` from `source` ("nick!user@host", or a nick) is from someone
   * you ignore on this server (#361). Your own lines never are.
   */
  private ignores(serverId: string, source: string | undefined, type: IgnoreType | undefined): boolean {
    const matchers = this.ignoreList(serverId);
    if (matchers.length === 0 || !source) return false;
    if (this.same(serverId, parseSource(source).name, this.servers.get(serverId)?.nick)) return false;
    return isIgnored(matchers, source, type, this.casemapping(serverId));
  }

  /** Runs `handle` with hidingLine set to `hidden`: see hidingLine. */
  private hiding(hidden: boolean, handle: () => void): void {
    this.hidingLine = hidden;
    try {
      handle();
    } finally {
      this.hidingLine = false;
    }
  }

  /** Chat's and Membership's way to the screen: nothing while hidingLine is set. */
  private showUnlessIgnored(serverId: string, buffer: string, message: ChatMessage): void {
    if (!this.hidingLine) this.pushMessage(serverId, buffer, message);
  }

  /** True if a line from someone else, live or for the Log, is a Mention. See isMentionIn. */
  private isMentionIn(serverId: string, target: string, text: string): boolean {
    return isMentionIn(this.servers.get(serverId), target, text, this.highlightsOf(serverId));
  }

  /** `name` folded with the server's casemapping, for use as a map key. See nameKey. */
  private key(serverId: string, name: string): string {
    return nameKey(name, this.casemapping(serverId));
  }

  /** `key` for one server, as the functions of channelRenames.ts take it. */
  private foldFor(serverId: string): (name: string) => string {
    return (name) => this.key(serverId, name);
  }

  /** True when the server sees `a` and `b` as one name. See sameNick. */
  private same(serverId: string, a: string | undefined, b: string | undefined): boolean {
    return sameNick(a, b, this.casemapping(serverId));
  }

  /**
   * Call once a connection knows its server's casemapping. If it differs from the one
   * the kept name keys were made with, those keys no longer match, so they are dropped:
   * read markers (the server sends them again for each JOIN), and whatever still waits
   * for an answer. Folding them again can't work: a key folded with rfc1459 no longer
   * says whether the name had "[" or "{".
   */
  private settleCasemapping(serverId: string): void {
    const server = this.servers.get(serverId);
    const ctrl = this.getControl(serverId);
    if (!server || server.casemapping === ctrl.keyCasemapping) return;
    ctrl.keyCasemapping = server.casemapping;
    ctrl.left = new Map([...ctrl.left.values()].map((name) => [this.key(serverId, name), name]));
    ctrl.joinKeys = new Map([...ctrl.joinKeys.values()].map((k) => [this.key(serverId, k.name), k]));
    this.readMarkerTracker.forget(serverId);
    this.forgetPendingRequests(serverId);
    this.outbox.casemappingChanged(serverId);
  }

  /** True (and forgets the request) if the user ran /join for this channel and it hasn't expired. */
  /** Remembers that you asked to join `channel`, so its JOIN moves the view there. */
  private noteRequestedJoin(serverId: string, channel: string): void {
    const channelKey = this.key(serverId, channel);
    this.requestedJoins.set(joinKey(serverId, channelKey), Date.now() + REQUESTED_JOIN_TTL_MS);
    // You want it back: its JOIN opens the buffer, and a reconnect rejoins it.
    this.getControl(serverId).left.delete(channelKey);
    // Even if the server renamed it once: the config's name means this channel again.
    const renames = this.channelRenames.get(serverId);
    if (renames) this.channelRenames.set(serverId, withoutRename(renames, channel, this.foldFor(serverId)));
  }

  private takeRequestedJoin(serverId: string, channel: string): boolean {
    const key = joinKey(serverId, this.key(serverId, channel));
    const expires = this.requestedJoins.get(key);
    this.requestedJoins.delete(key);
    return expires !== undefined && expires > Date.now();
  }

  /** Forgets the requests waiting for an answer: the connection that would answer is gone. */
  private forgetPendingRequests(serverId: string): void {
    const ctrl = this.getControl(serverId);
    ctrl.historyRequests = [];
    this.accountRegistrations.connectionLost(serverId);
    ctrl.pendingWhois.clear();
    ctrl.asked.clear();
    ctrl.whoRows = [];
    ctrl.cycling.clear();
    ctrl.motdAsked = false;
    ctrl.awayAsked = undefined;
    ctrl.topicOnJoin.clear();
    ctrl.awayShown.clear();
    const prefix = joinPrefix(serverId);
    for (const key of this.requestedJoins.keys()) {
      if (key.startsWith(prefix)) this.requestedJoins.delete(key);
    }
  }

  /** Forgets which "is away" texts were shown for this nick, in every buffer. */
  private forgetAwayShown(serverId: string, nick: string): void {
    this.getControl(serverId).awayShown.delete(this.key(serverId, nick));
  }

  /** The Session of a server when it is registered, so it can send. */
  /** Sends a CTCP reply NOTICE, on the background lane so it never delays a line you type. */
  private ctcpNotice(serverId: string, nick: string, text: string): boolean {
    return this.liveSession(serverId)?.send("NOTICE", [nick, text], { lane: "background" }) ?? false;
  }

  private liveSession(serverId: string): Session | undefined {
    const session = this.conns.get(serverId)?.session;
    return session?.state.kind === "registered" ? session : undefined;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): StoreSnapshot => this.snapshot;

  /**
   * Asks a Server for its Channel list; it shows on the snapshot (ServerState.channelList).
   * The first call for a Server also shows the list an earlier run saved, if any.
   * `includeSmall`: also channels with 1 or 2 users; by default, as the last list asked.
   * `ifStale`: only when there is no list, or it is old (see LIST_STALE_MS).
   * `ifMissing`: only when no LIST was ever complete, not even a saved one (Tab completion
   * of a channel name). Also after a LIST that failed, such as ergo's "wait a minute".
   * Returns the list as it is now, so a list just read from disk can be used at once.
   */
  requestChannelList(
    serverId: string,
    opts: { includeSmall?: boolean; ifStale?: boolean; ifMissing?: boolean } = {},
  ): ChannelList | undefined {
    // First, so a stopped Server shows its saved list too.
    this.channelLists.restore(serverId);
    const skip =
      !this.liveSession(serverId) ||
      (opts.ifStale && !this.channelLists.isStale(serverId)) ||
      (opts.ifMissing && this.channelLists.hasList(serverId));
    if (!skip) {
      const includeSmall = opts.includeSmall ?? this.channelLists.get(serverId)?.includeSmall;
      this.channelLists.request(serverId, { includeSmall });
    }
    return this.channelLists.get(serverId);
  }

  /** Calls `listener` for each live mention or DM, not for history playback or your own lines. */
  onMention(listener: (event: MentionEvent) => void): () => void {
    this.mentionListeners.add(listener);
    return () => this.mentionListeners.delete(listener);
  }

  /**
   * Calls `listener` with the mentions and DMs you missed while a connection was down,
   * once the history after the reconnect has arrived. See missed.ts.
   */
  onMissedMentions(listener: (events: MentionEvent[]) => void): () => void {
    this.missedListeners.add(listener);
    return () => this.missedListeners.delete(listener);
  }

  private readonly renders = new RenderGate(() => {
    this.syncUsers();
    this.flush();
  });

  /** How deep the Manager is in handling a Session's events. See emit. */
  private inEvent = 0;

  /** Asks for a render of the state. One that a Session's event asks for may wait during a burst; see RenderGate. */
  private emit(): void {
    this.renders.request(this.inEvent > 0);
  }

  /** Puts the user lists that changed into their channel buffers. See Membership.syncUsers. */
  private syncUsers(): void {
    for (const [serverId, conn] of this.conns) this.membership.syncUsers(serverId, conn.users);
  }

  private flush(): void {
    const servers: ServerState[] = [];
    for (const id of this.serverOrder) {
      const s = this.servers.get(id);
      if (s) {
        servers.push({
          ...s,
          channelList: this.channelLists.get(id),
          canListSmall: this.channelLists.canIncludeSmall(id),
        });
      }
    }
    this.snapshot = {
      servers,
      active: this.active ? { ...this.active } : null,
      pins: this.shownPins(),
      update: this.update,
      notices: this.notices,
    };
    for (const listener of this.listeners) {
      listener();
    }
  }

  /**
   * The nick last used, for when the welcome screen comes back after /close: the one
   * chosen there, or the nick of the last server closed, such as one from /nick.
   */
  private chosenNick: string | undefined;

  /**
   * The nick the welcome screen starts with: the one last used, or the default.
   * A /connect that names no nick, with no server on screen, uses it too.
   */
  welcomeNick(): string {
    return this.chosenNick ?? defaultNick();
  }

  /**
   * Runs a line from the welcome screen (src/ui/Welcome.tsx), a /connect or /demo, with
   * `nick` the one chosen there. A server it puts on screen calls `onLogin` once, at its
   * first login, if it is still on screen then. A /connect error leaves the welcome
   * screen up, with the error in the notices.
   */
  runFromWelcome(line: string, nick: string, onLogin: (serverId: string) => void): void {
    this.chosenNick = nick;
    this.handleInput(line);
    const server = this.active && this.servers.get(this.active.serverId);
    if (!server) return;
    const { id } = server;
    this.getControl(id).afterLogin = () => {
      if (this.active?.serverId === id) onLogin(id);
    };
  }

  /**
   * Shows a line from honk itself, not from a server, such as the update notice.
   * It goes to the first server's *status buffer, which is where honk starts. With no
   * server, it goes to the notices, which the welcome screen shows, and which move to
   * the *status of the first server added (see takeNotices). A command's reply with
   * no Buffer on screen comes here too, with its kind, such as "error". Neither a system
   * line nor an error counts as unread.
   */
  addAppNotice(text: string, kind: MessageKind = "system"): void {
    const id = this.serverOrder[0];
    if (id) return void this.pushMessage(id, STATUS_BUFFER, makeMessage(kind, text));
    // The welcome screen shows only the last few: /help alone writes many.
    this.notices = [...this.notices, makeMessage(kind, text)].slice(-MAX_NOTICES);
    this.emit();
  }

  /** /clear with no server: the welcome screen's lines go. */
  clearNotices(): void {
    this.notices = [];
    this.emit();
  }

  /**
   * The first server added takes the notices into its *status, as if they were written
   * there. There are none while a server is open: addAppNotice writes to its *status.
   */
  private takeNotices(): void {
    const id = this.serverOrder[0];
    if (!id) return;
    const notices = this.notices;
    this.notices = [];
    for (const notice of notices) this.pushMessage(id, STATUS_BUFFER, notice);
  }

  /**
   * Shows a line from honk itself in the buffer on screen, such as a hint about a key,
   * or an "error" such as a failed "linkCommand" (#515). With no buffer on screen, it
   * goes where addAppNotice puts it: the welcome screen.
   */
  addNoticeHere(text: string, kind: MessageKind = "system"): void {
    const active = this.active;
    if (!active) return this.addAppNotice(text, kind);
    this.pushMessage(active.serverId, active.buffer, makeMessage(kind, text));
  }

  /**
   * Shows that a newer release exists: a short label in the status bar, which
   * stays visible in every buffer, and the full lines in *status.
   */
  showUpdate(update: UpdateNotice, lines: string[]): void {
    this.update = { ...update };
    for (const line of lines) this.addAppNotice(line);
    this.emit();
  }

  /**
   * /update: asks GitHub for the latest release now, and returns the lines to show
   * where you typed it. A newer release shows in the status bar too, as at the start.
   * It never asks with a proxy set, like the check at the start (#377).
   */
  async checkForUpdate(): Promise<{ text: string; kind: MessageKind }[]> {
    if (!this.askForUpdate) return [{ text: "This honk cannot check for updates.", kind: "error" }];
    // One request at a time, however often you press Enter.
    if (this.checkingForUpdate) return [{ text: "honk is checking for updates already.", kind: "system" }];
    this.checkingForUpdate = true;
    let answer: UpdateAnswer;
    try {
      answer = await this.askForUpdate(this.proxied());
    } finally {
      this.checkingForUpdate = false;
    }
    if (answer.kind === "failed") return [{ text: answer.text, kind: "error" }];
    // "current" also takes out a notice an older answer put in the status bar.
    this.update = answer.kind === "newer" ? answer.update : null;
    this.emit();
    return answer.kind === "newer"
      ? answer.lines.map((text) => ({ text, kind: "system" }))
      : [{ text: answer.text, kind: "system" }];
  }

  /**
   * True when the config sets a proxy anywhere, also on a closed server: then honk
   * never asks GitHub for the latest release, since that request would go around it (#377).
   */
  proxied(): boolean {
    if (this.inEffect.proxy !== undefined) return true;
    return [...this.servers.values(), ...this.closedServers.values()].some((s) => s.config.proxy !== undefined);
  }

  /**
   * Adds a server from the config, and connects unless `autoConnect` is false.
   * `openDms` are the nicks of the DMs that were open when honk quit (see state.ts):
   * they open again with their Lines from the Log. On connect they ask for their read
   * marker and History (loadMissedDms, or loadOpenDms with no Sync marker). Its
   * Pinned buffers (see restorePins) open too, so its first connection joins the
   * pinned channels, as it joins every open channel. `renames` are its channels the
   * server renamed in an earlier run: the config's old names join the new ones.
   * `added` is for a server not from the config: "new" (/connect, --server) is remembered
   * after its first login, "remembered" (from state.json) is remembered already, and
   * "link" (a link on the command line) is never remembered. `linkOnly` is for a
   * remembered server a link opened: the link's nick and connect are for this run only,
   * and honk saves what it remembered. The link's channels wait for Enter (see
   * waitToJoin), and one you join is saved, as after any /join.
   */
  addServer(
    config: ServerConfig,
    openDms: readonly string[] = [],
    renames: ChannelRenames = {},
    added?: ServerControl["added"],
    linkOnly?: LinkOnly,
  ): void {
    // Another server takes the id of one closed in this run: the closed one's pins are not its own.
    if (this.closedServers.delete(config.id)) {
      this.pins = this.pins.filter((p) => p.serverId !== config.id);
      this.channelRenames.delete(config.id);
      this.pinnedByCommand.delete(config.id);
      this.loginByCommand.delete(config.id);
    }

    const existing = this.servers.get(config.id);
    if (existing) {
      setConfig(existing, config);
      existing.nick = config.nick;
    } else {
      const statusBuf = createBuffer(STATUS_BUFFER, "status");
      const server: ServerState = {
        id: config.id,
        name: config.name || config.host,
        config,
        status: "disconnected",
        nick: config.nick,
        casemapping: DEFAULT_CASEMAPPING,
        chantypes: DEFAULT_CHANTYPES,
        // What the Network's mode lines meant at its last 005, so the Lines from the Log
        // read right before the next one comes.
        modeSyntax: this.log?.modeSyntax(config.id),
        tls: resolvePort(config).tls,
        buffers: { [STATUS_BUFFER]: statusBuf },
        bufferOrder: [STATUS_BUFFER],
      };
      this.servers.set(config.id, server);
      this.controls.set(config.id, createControl());
      this.serverOrder.push(config.id);
      this.takeNotices();
      if (!this.channelRenames.has(config.id)) this.channelRenames.set(config.id, renames);
    }

    if (added) {
      const ctrl = this.getControl(config.id);
      ctrl.added = added;
      ctrl.stayOff = added === "remembered" && config.autoConnect === false;
      if (linkOnly) ctrl.linkOnly = linkOnly;
      if (added === "link") this.pushMessage(config.id, STATUS_BUFFER, makeMessage("system", linkText(config.host)));
      // Only a command pins a server you added (from state.json, or brought back): another may change it.
      if (config.tlsFingerprint) this.pinnedByCommand.add(config.id);
    }

    if (!this.active) {
      this.active = { serverId: config.id, buffer: STATUS_BUFFER };
    }
    this.logRecorder?.setNetwork(config.id, {
      display: config.name || config.host,
      exclude: config.logExclude ?? [],
    });
    // After setNetwork: a Buffer reads its Lines from the Log of its Network.
    for (const nick of openDms) {
      if (bufferKindFor(nick, this.chantypes(config.id)) === "dm") this.ensureBuffer(config.id, nick, "dm");
    }
    for (const pin of this.pins) {
      // No 005 yet, so a pin keeps the kind every channel type gives it: on IRCnet a
      // pinned "!chan" is a channel, which honk rejoins.
      if (pin.serverId === config.id) this.ensureBuffer(config.id, pin.buffer, bufferKindFor(pin.buffer, ANY_CHANTYPES), true);
    }
    if (this.reopen?.serverId === config.id) this.startReopen(config.id);
    this.emit();

    if (config.autoConnect !== false && config.host) {
      void this.connectServer(config.id);
    }
  }

  /**
   * Connects, or connects again now: the Session's backoff starts over. The Session
   * reconnects by itself after a lost connection; see onEvent. `readPasswords`: run
   * passwordCommand and serverPasswordCommand again, as for a connect you asked for. A
   * reconnect that honk starts by itself (after sleep, a network change, /reload) keeps
   * the passwords they gave, so a YubiKey needs no touch while you are away (#429).
   */
  async connectServer(serverId: string, { readPasswords = true } = {}): Promise<void> {
    const server = this.servers.get(serverId);
    if (!server || !server.config.host) return;

    const ctrl = this.getControl(serverId);
    ctrl.manualDisconnect = false;
    ctrl.fatalError = false;
    ctrl.stayOff = false;
    this.noteConnectionLost(serverId, ctrl);
    ctrl.registered = false;
    stopOnConnect(ctrl);
    ctrl.linkUp = false;
    this.outbox.drop(serverId);
    this.typing.reset(serverId);

    let conn = this.conns.get(serverId);
    // A Session keeps its login. A /connect with another nick needs a new one. Else the
    // Session stays, with the channels to rejoin and their keys.
    if (conn && (needsReconnect(conn.config, server.config) || this.proxyMoved(serverId, server.config))) {
      this.closeConnection(serverId, "Reconnecting");
      conn = undefined;
    }
    if (conn) conn.config = server.config;
    if (conn && readPasswords) conn.session.readPasswordsAgain();
    conn ??= this.openConnection(serverId, server);
    conn.users.clear();
    // "Connecting to ..." comes with the Session's "connecting" state.
    conn.session.connect();
  }

  /** A new Session for the server's config, with honk's listener on it. */
  private openConnection(serverId: string, server: ServerState): Connection {
    const cfg = server.config;
    const { port, tls } = this.endpoint(serverId);
    const proxy = cfg.proxy ?? this.inEffect.proxy;
    const socks = proxy !== undefined ? socksProxy(proxy, serverId) : undefined;
    const { passwordCommand, serverPasswordCommand, ...login } = sessionLogin(cfg);
    const session = new Session({
      blockLine: (body) => this.blocksLine(serverId, body),
      ...login,
      ...(socks ? { proxy: socks } : {}),
      ...(passwordCommand
        ? { readPassword: (signal) => this.passwordCommands(() => runPasswordCommand(passwordCommand, { signal })) }
        : {}),
      ...(serverPasswordCommand
        ? { readServerPassword: (signal) => this.passwordCommands(() => runPasswordCommand(serverPasswordCommand, { key: "serverPasswordCommand", signal })) }
        : {}),
      port,
      tls,
      ...(this.sts ? { sts: this.sts } : {}),
      away: () => this.servers.get(serverId)?.away || undefined,
      altNicks: () => this.servers.get(serverId)?.config.altNicks,
      // A listener of the layer threw, or the layer dropped a line.
      onBug: (err, where) => this.reportBug(serverId, describeEventError(where.replace(/^(listener|subscriber) on /, ""), err)),
      onReadBurst: (reading) => this.renders.burst(reading),
      ...this.protocol,
    });
    const users = new UserLists({
      fold: (name) => this.key(serverId, name),
      prefix: () => session.isupport.prefix,
      chanmodes: () => session.isupport.chanmodes,
    });
    const conn: Connection = {
      session,
      config: cfg,
      proxy,
      proxyHost: socks?.host,
      users,
      joined: false,
      reported: new Set(),
      reportedTooLong: false,
      monitor: new DmMonitor(
        (params) => session.send("MONITOR", params),
        (nick) => this.key(serverId, nick),
        (nick) => users.channelsOf(nick).length > 0,
      ),
      unsubscribe: session.subscribe((ev) => {
        this.inEvent++;
        try {
          this.onEvent(serverId, conn, ev);
        } finally {
          this.inEvent--;
        }
      }),
    };
    this.conns.set(serverId, conn);
    return conn;
  }

  /** Stops and forgets the server's Session. Its events stop at once. */
  private closeConnection(serverId: string, reason: string): void {
    const conn = this.conns.get(serverId);
    if (!conn) return;
    this.conns.delete(serverId);
    conn.unsubscribe();
    conn.session.stop(reason);
    // Its lists leave the screen now: the next Session starts with none.
    conn.users.clear();
    this.membership.syncUsers(serverId, conn.users);
  }

  /**
   * True while the server has a connection, an attempt, or a wait before the next one:
   * not before the first /connect, and not after /disconnect.
   */
  private isTrying(serverId: string): boolean {
    const st = this.conns.get(serverId)?.session.state;
    return st !== undefined && st.kind !== "idle" && !(st.kind === "stopped" && !st.fatal);
  }

  disconnectServer(serverId: string, reason = "Leaving"): void {
    const ctrl = this.getControl(serverId);
    const wasTrying = this.isTrying(serverId);
    ctrl.manualDisconnect = true;
    this.noteConnectionLost(serverId, ctrl);
    ctrl.registered = false;
    stopOnConnect(ctrl);
    ctrl.linkUp = false;
    this.forgetPendingRequests(serverId);
    this.outbox.drop(serverId);
    this.typing.reset(serverId);

    const conn = this.conns.get(serverId);
    // Sends QUIT when registered. The Session stays, with the channels to rejoin and
    // their keys, for the next /connect.
    conn?.session.stop(reason);
    conn?.users.clear();
    const server = this.servers.get(serverId);
    if (server) {
      server.status = "disconnected";
      server.reconnectInfo = undefined;
      this.pushMessage(
        serverId,
        STATUS_BUFFER,
        makeMessage("system", "Disconnected."),
      );
      if (wasTrying) this.emptyUserLists(serverId);
    }
  }

  disconnectAll(): void {
    this.readMarkerTracker.stop();
    if (this.wakeInterval) {
      clearInterval(this.wakeInterval);
      this.wakeInterval = null;
    }
    this.netWatcher.stop();
    this.dcc.closeServer();
    for (const id of [...this.serverOrder]) {
      if (this.isTrying(id)) this.disconnectServer(id);
    }
  }

  /**
   * Every event of a server's Session, in order: its lines, closed batches and state
   * changes. A bug in honk's handling of one is shown in *status (see reportBug), and
   * the next event goes on.
   */
  private onEvent(serverId: string, conn: Connection, ev: ProtocolEvent): void {
    try {
      switch (ev.kind) {
        case "message":
          return this.onMessage(serverId, conn, ev);
        case "batch-end":
          return this.onBatchEnd(serverId, conn, ev.batch);
        case "state":
          return this.onState(serverId, conn, ev.state);
        case "registered":
          return this.onRegistered(serverId, ev.nick);
        case "motd-end":
          return this.onMotdEnd(serverId, conn.session);
        case "ready":
          return this.onReady(serverId, conn, ev.restored);
        case "nick-retry":
          return this.onNickRetry(serverId, conn, ev.tried, ev.next, ev.numeric);
        case "identify-skipped":
          return void this.pushMessage(serverId, STATUS_BUFFER, makeMessage("system", IDENTIFY_SKIPPED[ev.why]));
        case "too-long":
          return this.onTooLong(serverId, conn);
        case "sent":
          return this.outbox.sent(serverId, ev.line);
        case "lag":
          return this.onLag(serverId, ev.ms, ev.waitingSince);
      }
    } catch (err) {
      this.reportBug(
        serverId,
        ev.kind === "message" ? describeLineError(ev.line.msg.command, lineText(ev.line.msg), err) : describeEventError(ev.kind, err),
      );
    }
  }

  /**
   * Shows a bug in honk in *status. Each bug once per connection, and a few at most: a
   * bug that hits every line of one kind, such as each NAMES reply, would otherwise push
   * everything else out of *status.
   */
  private reportBug(serverId: string, { key, text }: { key: string; text: string }): void {
    const conn = this.conns.get(serverId);
    if (!conn || conn.reported.has(key) || conn.reported.size >= MAX_BUG_REPORTS) return;
    neverThrow(() => {
      this.pushMessage(serverId, STATUS_BUFFER, makeMessage("system", text));
      // Only now: if showing the report threw, the next one may still get through.
      conn.reported.add(key);
    })();
  }

  /** A lag probe went, or its PONG came. The status bar shows the lag (#367). */
  private onLag(serverId: string, ms: number | undefined, waitingSince: number | undefined): void {
    const server = this.servers.get(serverId);
    if (!server) return;
    server.lagMs = ms;
    server.lagWaitingSince = waitingSince;
    this.emit();
  }

  private onState(serverId: string, conn: Connection, st: SessionState): void {
    const server = this.servers.get(serverId);
    const ctrl = this.getControl(serverId);
    if (!server) return;
    // A new link, or none: the server's MONITOR list is gone. onReady sends it again.
    if (st.kind !== "registered") {
      conn.monitor.stop();
      conn.regainAsked = false;
    }
    // Your user modes are gone on any new login, also a second 001 on the same link
    // (ZNC's network reconnected). The MODE or 221 after it says the new ones.
    server.userModes = undefined;
    // The lag of a link that ended means nothing for the next one.
    if (st.kind !== "registered") {
      server.lagMs = undefined;
      server.lagWaitingSince = undefined;
      // An invite is for this connection: the next one may come with a new nick.
      server.invites = undefined;
    }
    switch (st.kind) {
      case "connecting":
        conn.port = st.port;
        conn.how = tlsLabel(st);
        server.status = "connecting";
        server.reconnectInfo = undefined;
        server.tls = st.tls;
        this.pushMessage(
          serverId,
          STATUS_BUFFER,
          makeMessage(
            "system",
            `Connecting to ${hostPort(server.config.host, st.port)} (${tlsLabel(st)}) as ${server.config.nick}...`,
          ),
        );
        return;
      case "registering":
        ctrl.linkUp = true;
        ctrl.nickRefused = undefined;
        conn.nickTaken = undefined;
        conn.reported.clear();
        conn.reportedTooLong = false;
        conn.users.clear();
        ctrl.whois.clear();
        ctrl.motd = [];
        conn.networkSaid = false;
        this.pushMessage(serverId, STATUS_BUFFER, makeMessage("system", "Logging in..."));
        if (st.plaintextPassword) {
          this.pushMessage(
            serverId,
            STATUS_BUFFER,
            makeMessage("system", "Sending your password without TLS: anyone on the network path can read it."),
          );
        }
        return;
      case "waiting":
        this.channelLists.disconnected(serverId);
        return this.onAttemptEnded(serverId, conn, st);
      case "stopped":
        this.channelLists.disconnected(serverId);
        // After /disconnect, disconnectServer has said it.
        if (!ctrl.manualDisconnect) this.onAttemptEnded(serverId, conn, st);
        return;
      case "idle":
      case "registered":
        // "registered" has its own event.
        return;
    }
  }

  /**
   * An attempt ended. "waiting": the Session tries again after its backoff. "stopped"
   * with `fatal`: a retry would get the same answer, so honk stops until /connect.
   */
  private onAttemptEnded(
    serverId: string,
    conn: Connection,
    st: Extract<SessionState, { kind: "waiting" | "stopped" }>,
  ): void {
    const server = this.servers.get(serverId);
    const ctrl = this.getControl(serverId);
    if (!server) return;
    const wasUp = ctrl.linkUp;
    ctrl.linkUp = false;
    // The delivery check already said why (deliveryTimedOut).
    const at = { ...this.endpoint(serverId), ...(conn.port ? { port: conn.port } : {}) };
    const text = st.why === LOOKS_DEAD ? null : describeEnd(st, at, {
      pinFromCommand: this.pinnedByCommand.has(serverId),
      proxyHost: conn.proxyHost,
      serverName: conn.config.tlsServerName,
    });
    const sts = st.why.startsWith("STS:");
    if (text) this.pushMessage(serverId, STATUS_BUFFER, makeMessage(sts ? "system" : "error", text));

    this.noteConnectionLost(serverId, ctrl);
    ctrl.registered = false;
    stopOnConnect(ctrl);
    this.forgetPendingRequests(serverId);
    this.outbox.drop(serverId);
    this.typing.reset(serverId);
    conn.users.clear();

    if (st.kind === "stopped") {
      ctrl.fatalError = true;
      server.status = "error";
      server.reconnectInfo = undefined;
      this.emit();
      return;
    }
    // An STS upgrade said where it goes; nothing was lost.
    if (wasUp && !sts) {
      this.pushMessage(serverId, STATUS_BUFFER, makeMessage("system", "Connection lost."));
      this.emptyUserLists(serverId);
    }
    // An STS upgrade connects again at once, with TLS: no attempt to count.
    if (sts) {
      server.status = "connecting";
      server.reconnectInfo = undefined;
      return this.emit();
    }
    server.status = "reconnecting";
    server.reconnectInfo = { attempt: st.failures, nextRetryAt: st.retryAt };
    const secs = Math.max(1, Math.round((st.retryAt - Date.now()) / 1000));
    this.pushMessage(
      serverId,
      STATUS_BUFFER,
      makeMessage("system", `Reconnecting in ${secs}s (attempt ${st.failures})...`),
    );
  }

  /** 001: logged in. A second one on the same link means a Bouncer's network came back (ZNC). */
  private onRegistered(serverId: string, nick: string): void {
    const server = this.servers.get(serverId);
    if (!server) return;
    const ctrl = this.getControl(serverId);
    ctrl.registered = true;
    const afterLogin = ctrl.afterLogin;
    ctrl.afterLogin = undefined;
    // After the login's own work, which the server's channel list may need.
    if (afterLogin) queueMicrotask(afterLogin);
    ctrl.targetsAsked = false;
    ctrl.ready = false;
    ctrl.realname = undefined;
    ctrl.missedTargets = undefined;
    // Each connection starts from the default, whatever an earlier one said: a server
    // that sends no CASEMAPPING uses rfc1459. The 005 lines that follow may change it.
    // The mode syntax stays: the Lines on screen were read with it, and the Network
    // most likely still uses it. A 005 with PREFIX or CHANMODES replaces it.
    server.casemapping = DEFAULT_CASEMAPPING;
    server.chantypes = DEFAULT_CHANTYPES;
    this.logRecorder?.registered(serverId);
    this.readMarkerTracker.onConnected(serverId);
    ctrl.markReadFailShown = false;

    server.status = "connected";
    server.reconnectInfo = undefined;
    server.nick = nick || server.nick;
    const conn = this.conns.get(serverId);
    const session = conn?.session;
    this.noteBouncer(server, session);
    // Without chathistory, honk asks for nothing. A Bouncer such as ZNC plays its
    // Lines back by itself, and that playback fills the offline time.
    endOffline(server, session?.caps.has("draft/chathistory") === true || session?.isBouncer === true);
    const at = this.endpoint(serverId);
    const text = connectedText({
      host: at.host,
      port: conn?.port ?? at.port,
      how: conn?.how ?? (at.tls ? "TLS" : "no TLS"),
      nick: server.nick,
      refused: ctrl.nickRefused,
    });
    this.pushMessage(serverId, STATUS_BUFFER, makeMessage("system", text));
    // Said once: a Bouncer's second 001 on this link is not about this nick.
    ctrl.nickRefused = undefined;
    if (ctrl.added === "new" && rememberable(server.config)) {
      ctrl.added = "remembered";
      this.pushMessage(serverId, STATUS_BUFFER, makeMessage("system", rememberText(at.host)));
    }
  }

  /**
   * The MOTD has ended: the casemapping is final, and the Session's rejoin has not gone
   * out yet. The server's "onConnect" lines (#363) run now, in order, as if typed in its
   * *status, so they go before every JOIN: the Session's rejoin after a reconnect, and
   * autojoin at "ready". Not at 001: the 005 lines that come after it could change the
   * casemapping, and settleCasemapping would forget what these lines wait for, such as
   * the Echo of a /msg. A line that fails says so in *status, and the next one still runs.
   */
  private onMotdEnd(serverId: string, session: Session): void {
    this.settleCasemapping(serverId);
    // A second 001 on the same link starts the list over.
    stopOnConnect(this.getControl(serverId));
    this.runOnConnect(serverId, session, this.servers.get(serverId)?.config.onConnect ?? []);
  }

  /**
   * Runs onConnect `lines` up to a "/delay", then the rest after it (#363). While a delay
   * waits, the Session holds its rejoin and "ready", so the channels join after the last
   * line; `release` ends that hold. A connection that ends stops the list (stopOnConnect).
   * `$nick` in a line is your nick when that line runs, so after a /delay too (withNick).
   *
   *   ["/msg BotServ LOGIN goose pw", "/delay 3", "/msg bot !op"]
   *   -> PRIVMSG BotServ, 3 s, PRIVMSG bot, then the JOINs
   */
  private runOnConnect(serverId: string, session: Session, lines: readonly string[], release?: () => void): void {
    const ctrl = this.getControl(serverId);
    for (const [i, line] of lines.entries()) {
      const ms = onConnectDelay(line);
      if (ms === undefined) {
        const nick = this.servers.get(serverId)?.nick ?? "";
        this.commands.run(withNick(line, nick).slice(1), { serverId, buffer: STATUS_BUFFER }, true);
        continue;
      }
      // The config refuses a /delay honk can't use, so this does not happen.
      if (ms === null) continue;
      const held = release ?? session.holdRejoin();
      ctrl.onConnectTimer = setTimeout(() => {
        ctrl.onConnectTimer = undefined;
        this.runOnConnect(serverId, session, lines.slice(i + 1), held);
      }, ms);
      return;
    }
    release?.();
  }

  /**
   * The MOTD has ended, the NickServ login is over, and a Bouncer has replayed our
   * channels: time to join. A server has sent all its 005 lines by now, so the
   * casemapping is final, and the Log knows the Network (and its Sync marker).
   */
  private onReady(serverId: string, conn: Connection, restored: readonly string[]): void {
    this.getControl(serverId).ready = true;
    this.settleCasemapping(serverId);
    this.logRecorder?.ready(serverId);
    this.reloadEarlyBuffers(serverId);
    if (restored.length > 0) {
      this.pushMessage(
        serverId,
        STATUS_BUFFER,
        makeMessage("system", `Rejoined ${restored.join(", ")} (restored by the bouncer).`),
      );
    }
    this.hintSasl(serverId, conn);
    this.autojoin(serverId, conn, restored);
    this.askMissedDms(serverId, conn.session);
    this.restoreAway(serverId, conn.session);
    this.startMonitor(serverId, conn);
  }

  /**
   * The NickServ method on a server where "authMethod": "sasl" could log in (see
   * Session.offersSaslMethod): says once per run that SASL never sends the password to
   * a nick (#513).
   */
  private hintSasl(serverId: string, conn: Connection): void {
    const ctrl = this.getControl(serverId);
    if (ctrl.saslHinted || conn.config.authMethod !== "NickServ" || !conn.session.offersSaslMethod) return;
    ctrl.saslHinted = true;
    this.pushMessage(serverId, STATUS_BUFFER, makeMessage("system", SASL_HINT));
  }

  /**
   * MONITOR for the open DMs, and for your own nick when the server refused it at this
   * login (#469): when it goes offline, such as your ghost timing out, honk takes it back.
   * Not behind a Bouncer, which keeps your nick on the Network itself, nor with
   * "regainNick": false.
   */
  private startMonitor(serverId: string, conn: Connection): void {
    const { session } = conn;
    // An onConnect line, such as a /nick or a NickServ REGAIN, may have changed the nick by now.
    const taken = conn.nickTaken;
    const self =
      taken !== undefined &&
      !this.same(serverId, session.nick, taken) &&
      !session.isBouncer &&
      this.servers.get(serverId)?.config.regainNick !== false
        ? taken
        : undefined;
    conn.monitor.start(session.isupport.monitorLimit, this.openDmNicks(serverId), session.isBouncer, self);
    conn.regainAsked = false;
  }

  /**
   * MONITOR says the nick honk waits to take back went offline (731): honk sends NICK
   * for it once. If someone else takes it first, the next 731 tries again, so two
   * clients that want one nick never take it back and forth.
   */
  private regain(conn: Connection): void {
    const nick = conn.monitor.self;
    // A NICK went out already: its answer says if it worked.
    if (nick === undefined || conn.regainAsked) return;
    conn.regainAsked = true;
    conn.session.send("NICK", [nick]);
  }

  /**
   * Your nick changed to `to`, or you typed /nick: honk stops waiting to take the nick
   * back, and MONITOR drops it. Returns the line for *status when honk's own NICK got it.
   */
  private stopRegain(serverId: string, conn: Connection, to?: string): string | undefined {
    // Also before "ready": a /nick in onConnect means honk never starts.
    conn.nickTaken = undefined;
    const nick = conn.monitor.self;
    if (nick === undefined) return undefined;
    const asked = conn.regainAsked;
    conn.regainAsked = false;
    conn.monitor.stopSelf();
    return asked && this.same(serverId, to, nick) ? `You are ${to} again.` : undefined;
  }

  /**
   * Which Bouncer, if any, this connection goes through, for the sidebar and the
   * status bar. It stays after a disconnect, so the row does not change while honk
   * reconnects.
   */
  private noteBouncer(server: ServerState, session: Session | undefined): void {
    if (!session) return;
    const bouncer = session.bouncer;
    if (server.bouncer === bouncer) return;
    server.bouncer = bouncer;
    this.emit();
  }

  /**
   * The nicks of the server's open DMs, in sidebar order, for MONITOR. A Bouncer's own
   * users, such as ZNC's *status, are not on the Network, so they are left out.
   */
  private openDmNicks(serverId: string): string[] {
    const server = this.servers.get(serverId);
    if (!server) return [];
    return server.bufferOrder.flatMap((key) => {
      const buf = server.buffers[key];
      return buf?.kind === "dm" && !buf.name.startsWith("*") ? [buf.name] : [];
    });
  }

  /** The open DMs changed: MONITOR follows them. */
  private syncMonitor(serverId: string): void {
    const monitor = this.conns.get(serverId)?.monitor;
    if (monitor?.active) monitor.sync(this.openDmNicks(serverId));
  }

  /** "dave is offline" or "dave is back online" in the dave DM, if it is still open. */
  private showPresence(serverId: string, { nick, presence }: PresenceChange): void {
    if (!this.hasBuffer(serverId, nick)) return;
    this.pushMessage(serverId, nick, makeMessage("system", presence === "online" ? backOnlineText(nick) : offlineText(nick)));
  }

  /**
   * You were away when the last connection ended: a new connection starts not away, so
   * honk sends your /away text again. A Bouncer that kept you away answers 306 too.
   * An away state with no text (an unasked 306) is not sent: it is dropped. With
   * draft/pre-away the text already went before CAP END (#381), so nothing is sent.
   */
  private restoreAway(serverId: string, session: Session): void {
    const server = this.servers.get(serverId);
    if (server?.away === undefined) return;
    if (!server.away) {
      server.away = undefined;
      return;
    }
    if (session.awaySentEarly) return;
    this.getControl(serverId).awayAsked = server.away;
    session.send("AWAY", [server.away]);
  }

  /**
   * Joins the config's channels, and on a new Session also the channel buffers already
   * open. A reconnect of the same Session rejoins its channels by itself, with their
   * keys, so honk sends only what is missing: a config channel that failed to join, for
   * example. Through a Bouncer that restored channels, the Bouncer owns the list (#52).
   */
  private autojoin(serverId: string, conn: Connection, restored: readonly string[]): void {
    const server = this.servers.get(serverId);
    if (!server) return;
    const session = conn.session;
    const first = !conn.joined;
    conn.joined = true;
    if (session.isBouncer && restored.length > 0) return;
    const pending = new Set(
      [...session.channels, ...session.rejoining].map((c) => this.key(serverId, c.name)),
    );
    const want: { name: string; key?: string }[] = [];
    const joinKeys = this.getControl(serverId).joinKeys;
    for (const name of this.wantedChannels(serverId, server, first)) {
      const key = this.key(serverId, name);
      // A channel you were kicked from waits for your /join.
      if (pending.has(key) || isKicked(server, name)) continue;
      pending.add(key);
      const joinKey = joinKeys.get(key)?.key;
      want.push(joinKey ? { name, key: joinKey } : { name });
    }
    if (want.length === 0) return;
    for (const r of session.join(want).refused) {
      this.pushMessage(serverId, STATUS_BUFFER, makeMessage("error", `Can't join ${r.name}: ${r.reason}`));
      if (this.isReopen(serverId, r.name)) this.reopenFailed(serverId);
    }
  }

  /**
   * The channels this server should be in: the config's (by their new names, after a
   * rename), then the open channel buffers if `open`, once each, but not one you left
   * or one from a link that waits for Enter. autojoin joins them, and rememberedServers
   * saves them.
   */
  private wantedChannels(serverId: string, server: ServerState, open: boolean): string[] {
    const renames = this.channelRenames.get(serverId) ?? {};
    const fold = this.foldFor(serverId);
    const configured = (server.config.channels ?? []).map((name) => renamedName(renames, name, fold));
    const left = this.getControl(serverId).left;
    const seen = new Set<string>();
    const opened = open
      ? server.bufferOrder.flatMap((key) => {
          const buf = server.buffers[key];
          return buf?.kind === "channel" && !buf.joinOnEnter ? [buf.name] : [];
        })
      : [];
    return [...configured, ...opened].filter((name) => {
      const key = this.key(serverId, name);
      if (seen.has(key) || left.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  /** At login, the server refused our nick: the Session tries the next one. */
  private onNickRetry(serverId: string, conn: Connection, tried: string, next: string, numeric: string): void {
    const server = this.servers.get(serverId);
    if (!server) return;
    server.nick = next;
    // Taken, maybe by your own ghost: honk may take it back later (#469). A 432 (invalid) never frees up.
    if (numeric !== "432" && this.same(serverId, tried, conn.config.nick)) conn.nickTaken = tried;
    this.getControl(serverId).nickRefused ??= tried;
    this.pushMessage(
      serverId,
      STATUS_BUFFER,
      makeMessage("system", `Nick ${tried} is not available, trying ${next}...`),
    );
  }

  /** Once per connection: a broken server may send many. */
  private onTooLong(serverId: string, conn: Connection): void {
    if (conn.reportedTooLong) return;
    conn.reportedTooLong = true;
    this.pushMessage(
      serverId,
      STATUS_BUFFER,
      makeMessage(
        "system",
        `The server sent a line longer than ${MAX_LINE_BYTES} bytes. honk dropped it, and drops any more like it.`,
      ),
    );
  }

  /** One line from the server, in wire order. */
  private onMessage(serverId: string, conn: Connection, ev: Extract<ProtocolEvent, { kind: "message" }>): void {
    const ctrl = this.getControl(serverId);
    const { line, view: v } = ev;
    const msg = line.msg;
    // Anything from the server shows the connection worked until now. See missed.ts.
    const now = Date.now();
    ctrl.lastHeardAt = now;
    // For the Log's Sync marker: the newest server time of a line outside any batch.
    // History never moves it, or the marker would skip a gap. A line from a broken
    // server clock has honk's time, not the server's (see Stream.receive).
    if (this.logRecorder && !line.batch && line.timeFromServer) {
      if (line.time > (ctrl.newestServerTime ?? 0)) ctrl.newestServerTime = line.time;
    }
    // The server's answer to one of your client tags, such as a 404 for a typing notice
    // in a +m channel, shows nothing (ClientTagSender.answered).
    if (this.clientTags.waitsForAnswers) {
      const label = labelOf(msg.tags, line.batch);
      if (label !== undefined && this.clientTags.answered(label, msg.command)) return;
    }
    // A deleted Line. One in History comes at the end of its batch (History.batchEnd).
    if (msg.command === "REDACT") {
      if (!ev.history) this.redactions.redact(serverId, line);
      return;
    }
    // History comes whole at the end of its batch (History.batchEnd). Changes no live state.
    if (ev.history) return;
    // A draft/multiline message comes whole at the end of its batch (onMultiline). A
    // line after honk cut its batch short shows on its own.
    if (batchOf(line, MULTILINE_BATCH)?.closed === false) return;
    if (!this.servers.has(serverId)) return;
    // The host of the nick that sent it, for /ban. A JOIN's comes after the join, below.
    // An old line, such as ZNC's playback, may carry a host the nick no longer has.
    const fresh = !ev.replayed && isRecent(line, now);
    if (fresh && msg.command !== "JOIN") conn.users.seen(msg.source);
    // A PRIVMSG or NOTICE with the bot tag: its nick is a bot (#378). Not from an old
    // line, whose nick may belong to someone else now.
    const bot = msg.tags.has("bot");
    if (fresh && bot && v && (v.type === "privmsg" || v.type === "notice") && v.from) conn.users.markBot(v.from);
    switch (msg.command) {
      case "PONG":
        return this.outbox.pong(serverId, msg.params.at(-1) ?? "");
      case "INVITE":
        return this.onInvite(serverId, msg, fresh);
      case "REGISTER":
      case "VERIFY":
        return this.accountRegistrations.reply(serverId, msg.command, msg.params);
      case "SETNAME":
        return this.onSetname(serverId, msg, ev.replayed);
    }
    if (!v) return;
    const tags = lineTags(line, msg.tags.get("msgid"), bot);
    // A line of someone you ignore goes to the Log, not to the screen (#361).
    const ctcp = v.type === "privmsg" || v.type === "notice" ? v.ctcp : undefined;
    const hidden = this.ignores(serverId, msg.source, ignoreTypeOf(v.type, ctcp));
    this.hiding(hidden, () => this.onView(serverId, conn, ev, v, tags, fresh));
  }

  /** A line onMessage read, by its type. hidingLine is set for a line of someone you ignore. */
  private onView(
    serverId: string,
    conn: Connection,
    ev: Extract<ProtocolEvent, { kind: "message" }>,
    v: Known,
    tags: LineTags,
    fresh: boolean,
  ): void {
    const { line } = ev;
    const msg = line.msg;
    switch (v.type) {
      case "privmsg":
        // A query a bouncer plays back is old: its asker is not waiting any more. One
        // from someone you ignore gets no answer.
        if (fresh && !this.hidingLine && this.inEffect.ctcpReplies) this.ctcpReplies.privmsg(serverId, v, ev.ctx);
        // A DCC offer is a CTCP: one a bouncer plays back is old and never one you can
        // accept, and one from someone you ignore for "ctcp" shows nothing.
        if (v.ctcp?.command === "DCC") {
          if (fresh && !this.hidingLine && isCtcpToMe(v, ev.ctx)) this.dcc.offer(serverId, msg.source ?? v.from, v.ctcp.text);
          return;
        }
        // PROTOTYPE e2e: a protocol line never shows as text. Only a fresh one to you counts:
        // a bouncer's playback of an old handshake must not start one.
        if (!v.ctcp && isSecureLine(v.text)) {
          const me = this.servers.get(serverId)?.nick ?? "";
          if (fresh && !this.hidingLine && this.same(serverId, v.target, me)) {
            this.secure.incoming(serverId, v.from, v.text, this.same(serverId, v.from, this.servers.get(serverId)?.nick ?? ""));
          }
          return this.typingEnds(serverId, v.from, v.target);
        }
        this.chat.privmsg(serverId, v, tags);
        return this.typingEnds(serverId, v.from, v.target);
      case "notice":
        // A CTCP reply, such as to /ping. See ctcpQueries.ts. One a bouncer plays back is old.
        if (v.ctcp) {
          if (!fresh || this.hidingLine) return;
          // "DCC REJECT": someone declined a file you offered.
          if (v.ctcp.command === "DCC" && isCtcpToMe(v, ev.ctx) && this.dcc.reject(serverId, msg.source ?? v.from, v.ctcp.text)) return;
          this.ctcpQueries.notice(serverId, v, ev.ctx);
          return;
        }
        // A NOTICE from the server itself about a running LIST belongs to the Channel list.
        if (!isUserSender(v.from) && this.channelLists.notice(serverId, v.text)) return;
        this.chat.notice(serverId, v, tags);
        return this.typingEnds(serverId, v.from, v.target);
      case "tagmsg":
        return this.onTagmsg(serverId, v, msg.tags, fresh);
      case "join":
        // Only a Bouncer replays our JOINs (#51). A direct server's JOIN is a real one.
        this.membership.join(serverId, conn.users, v, tags, ev.replayed && ev.ctx.isBouncer, splitOf(line));
        if (fresh) conn.users.seen(msg.source);
        return;
      case "part":
        this.typing.stopped(serverId, this.bufferKey(serverId, v.channel), v.nick);
        return this.membership.part(serverId, conn.users, v, tags);
      case "quit": {
        this.typing.quit(serverId, v.nick);
        this.membership.quit(serverId, conn.users, v, tags, splitOf(line));
        // A 731 that came before this QUIT waited for it. See monitor.ts.
        const offline = conn.monitor.quit(v.nick);
        if (offline) this.showPresence(serverId, offline);
        return;
      }
      case "kick":
        // Kicked yourself, you see nobody's typing there any more.
        if (this.same(serverId, v.nick, ev.ctx.nick)) this.typing.clearBuffer(serverId, this.bufferKey(serverId, v.channel));
        else this.typing.stopped(serverId, this.bufferKey(serverId, v.channel), v.nick);
        return this.membership.kick(serverId, conn.users, v, tags, ev.kickedKey);
      case "nick": {
        const own = this.same(serverId, v.from, ev.nickBefore);
        const ownText = own ? this.stopRegain(serverId, conn, v.to) : undefined;
        // A new nick is someone else to Typing: its next notice shows the new one.
        this.typing.quit(serverId, v.from);
        return this.membership.nick(serverId, conn.users, v, ev.nickBefore, tags, ownText);
      }
      case "rename":
        return this.membership.rename(serverId, conn.users, v, tags);
      case "topic":
        return this.membership.topic(serverId, v, tags);
      case "mode":
        return this.membership.mode(serverId, conn.users, v, tags);
      case "markread": {
        // The loose parse, as before: a server time with no fraction counts too.
        const mark = parseMarkRead(msg.params);
        if (mark) this.onReadMarker(serverId, mark.target, mark.time);
        return;
      }
      case "standard-reply":
        return this.onStandardReply(serverId, v, line);
      case "numeric":
        // "Not in it" or "no such channel" for a channel you closed: you are out, as you wanted.
        if (ev.answersPart) return;
        return this.onNumericLine(serverId, conn, v.code, v.args);
      case "chghost":
        return conn.users.setHost(v.nick, v.host);
      case "away":
        // An old line, such as a Bouncer's playback, may be about someone who came back.
        // Your own away state is server.away, from 305 and 306.
        if (!fresh || this.same(serverId, v.nick, ev.ctx.nick)) return;
        conn.users.setAway(v.nick, v.text !== "");
        return this.emit();
      case "error":
        // An ERROR ends the attempt: onAttemptEnded says why.
        return;
      case "wallops":
        // To every user with +w, from an IRC operator or a server: news about the network.
        // One a Bouncer plays back is old news, and a KILL it plays back was not of this link.
        if (!fresh) return;
        return void this.pushMessage(serverId, STATUS_BUFFER, makeMessage("system", wallopsText(v.from, v.text)));
      case "kill":
        // An IRC operator or a server cut you off. The ERROR and the reconnect come after.
        if (!fresh || !this.same(serverId, v.nick, ev.ctx.nick)) return;
        return void this.pushMessage(serverId, STATUS_BUFFER, makeMessage("error", killText(v.by, v.reason)));
    }
  }

  /**
   * A TAGMSG: client-only tags with no text (IRCv3 message-tags). Each tag honk knows
   * goes to the module for it; the others are dropped.
   *
   *   @+typing=active :alice!a@h TAGMSG #honk   -> Typing: "alice is typing" in #honk
   *
   * Only for a Buffer that is open: a tag opens no DM. Each tag decides which lines
   * count: typing, only a live one from someone else that you don't ignore.
   */
  private onTagmsg(serverId: string, v: ViewOf<"tagmsg">, tags: ReadonlyMap<string, string>, fresh: boolean): void {
    const buffer = this.senderBuffer(serverId, v.from, v.target);
    if (buffer === undefined) return;
    const self = this.same(serverId, v.from, this.servers.get(serverId)?.nick);
    const typing = tags.get("+typing");
    if (isTypingState(typing) && fresh && !self && !this.hidingLine) this.typing.received(serverId, buffer, v.from, typing);
  }

  /** A message from `from` to `target` ends their typing there (typing.md). */
  private typingEnds(serverId: string, from: string, target: string): void {
    if (!this.typing.someoneTypes(serverId)) return;
    const buffer = this.senderBuffer(serverId, from, target);
    if (buffer !== undefined) this.typing.stopped(serverId, buffer, from);
  }

  /**
   * The key of the open Buffer a line from `from` to `target` belongs to: the channel,
   * also for "@#honk", or the DM with `from`. Undefined when that Buffer is not open.
   */
  private senderBuffer(serverId: string, from: string, target: string): string | undefined {
    const server = this.servers.get(serverId);
    if (!server || !from) return undefined;
    const name = routeLine(target, "", from, false, this.statusmsgOf(serverId), server.chantypes).target;
    const key = this.bufferKey(serverId, name);
    return server.buffers[key] ? key : undefined;
  }

  /** The server's STATUSMSG, such as "@+": the prefixes of "@#honk". */
  private statusmsgOf(serverId: string): string {
    return this.conns.get(serverId)?.session.isupport.statusmsg ?? DEFAULT_STATUSMSG;
  }

  /**
   * True when a client-only tag such as "typing" can go to the server now: it is
   * connected with message-tags, and its CLIENTTAGDENY does not block the tag. Also
   * labeled-response, so honk knows which error answers the TAGMSG: a server refuses
   * one as it refuses a PRIVMSG (401 for a nick that left, 404 in a +m channel), and
   * that error must not show, or mark a message of yours "not sent".
   */
  private tagGoesThrough(serverId: string, tag: string): boolean {
    const session = this.liveSession(serverId);
    if (!session) return false;
    const { caps } = session;
    return caps.has("message-tags") && caps.has("labeled-response") && caps.has("batch") && session.isupport.allowsClientTag(tag);
  }

  /**
   * The input of the active Buffer holds `text` now, after a change you typed. Sends
   * your typing notices there with "sendTyping": true. See Typing.typed.
   */
  typed(text: string): void {
    if (!this.inEffect.sendTyping || !this.active) return;
    const { serverId, buffer } = this.active;
    const kind = this.servers.get(serverId)?.buffers[this.bufferKey(serverId, buffer)]?.kind;
    if ((kind !== "channel" && kind !== "dm") || this.demo.has(serverId) || this.whyNotTalk(serverId, buffer)) return;
    this.typing.typed(serverId, buffer, text);
  }

  /** Your own JOIN: the focus, the "You joined" Line, and the channel's latest History. See Membership.join. */
  private onOwnJoin(
    serverId: string,
    channel: string,
    buf: BufferState | null,
    joinTags: LineTags,
    replayed: boolean,
  ): void {
    const conn = this.conns.get(serverId);
    if (!conn) return;
    // The JOIN of a /join sent before you closed it: the PART that follows answers it,
    // and no buffer opened.
    if (!conn.session.isIn(channel)) return;
    const ctrl = this.getControl(serverId);
    // A JOIN after a /join 0: the PARTs it sent came before.
    ctrl.leavingAll = false;
    const channelKey = this.key(serverId, channel);
    ctrl.cycling.delete(channelKey);
    if (ctrl.left.has(channelKey)) {
      // A Bouncer kept you in a channel you closed while it was down: leave it now.
      if (replayed) {
        this.removeBuffer(serverId, channel);
        this.leave(serverId, channel, "");
        return;
      }
      // The server put you in it (or another client of yours on a Bouncer did): it is open again.
      ctrl.left.delete(channelKey);
    }
    // Back in a channel you were kicked from, or in one from a link, however you got there.
    const server = this.servers.get(serverId);
    if (server) this.endInvite(server, channel);
    if (server && (buf?.kicked || buf?.joinOnEnter)) {
      putBuffer(server, this.bufferKey(serverId, channel), { ...buf, kicked: false, joinOnEnter: false });
    }
    ctrl.joinKeys.delete(channelKey);
    // Switch for a /join, or from this server's *status (auto-join at startup).
    // Auto-joins and reconnect re-joins never take focus from another buffer.
    const requested = this.takeRequestedJoin(serverId, channel);
    if (requested) ctrl.topicOnJoin.add(channelKey);
    // The buffer on screen when honk quit takes the focus when it joins, and no other auto-join does.
    // While honk waits, the *status on screen is the waiting server's (see startReopen).
    // setActive ends the wait.
    const onStatus = this.active?.serverId === serverId && this.active.buffer === STATUS_BUFFER;
    if (requested || (onStatus && (!this.reopen || this.isReopen(serverId, channel)))) {
      this.setActive(serverId, channel);
    }
    // With the JOIN's msgid and time, the same Line from the Log is a Replay of
    // this one, whatever the clocks say and however the server cases the name.
    if (!replayed) {
      this.pushMessage(
        serverId,
        channel,
        makeMessage("join", selfJoinText(channel), { tags: joinTags, isSelf: true }),
      );
    }
    // Ask for the latest History. The Sync marker is for the whole Network: when the
    // Buffer has Lines from the Log, the Log holds this channel up to the marker, so
    // ask only for the newer ones. A channel the Log never held gets the latest 50.
    // (/join opens the Buffer before the server's JOIN, so being open says nothing.)
    const session = conn.session;
    // Who is away, and who is a bot, of the users already in it (#189). AWAY and bot
    // tags keep it up to date after that. Not shown: see onWhoRow. Without away-notify
    // and BOT=, the reply would change nothing.
    if (session.caps.has("away-notify") || session.isupport.has("BOT")) {
      // On the background lane, as History: it waits behind the lines you type.
      session.send("WHO", whoQuery(channel, session.isupport.has("WHOX")), { lane: "background" });
    }
    if (session.caps.has("draft/chathistory")) {
      const held = buf?.messages.some((m) => m.logId !== undefined) === true;
      const since = held ? this.logRecorder?.historySince(serverId) : undefined;
      const anchor = since === undefined ? "*" : timestampParam(since);
      requestHistory(session, "LATEST", channel, anchor, clampLimit(LATEST_LIMIT, session.chathistoryLimit));
      this.logRecorder?.askedLatest(serverId, channel);
    }
  }

  /**
   * INVITE <target> <channel>. With invite-notify, channel members also see invites for
   * other people. Those go to the channel's buffer when honk has one, since they are
   * about that channel, or else to *status. They never open a new buffer.
   *
   * An invite to you is kept in the server's invites, for the omnibox's "Join #secret"
   * row, when it is `fresh`: not an old line such as a Bouncer's playback. honk never
   * joins on its own.
   */
  private onInvite(serverId: string, msg: Message, fresh: boolean): void {
    if (this.ignores(serverId, msg.source, "invites")) return;
    const by = nickOf(msg) || "Someone";
    const [target, channel = ""] = msg.params;
    if (target !== undefined && !this.same(serverId, target, this.servers.get(serverId)?.nick)) {
      const inChannel = bufferKindFor(channel, this.chantypes(serverId)) === "channel" && this.hasBuffer(serverId, channel);
      this.pushMessage(
        serverId,
        inChannel ? channel : STATUS_BUFFER,
        makeMessage("system", `${by} invited ${target} to ${channel}`, { clickableNames: true }),
      );
      return;
    }
    const server = this.servers.get(serverId);
    // Not for a channel you are in: a later /part must not offer to join it again.
    if (fresh && server && channel && !this.conns.get(serverId)?.session.isIn(channel)) {
      this.endInvite(server, channel);
      server.invites = [{ channel, by }, ...(server.invites ?? [])].slice(0, MAX_INVITES);
    }
    this.pushMessage(
      serverId,
      this.replyTarget(serverId),
      makeMessage("system", `${by} invited you to ${channel}. Type /join ${channel} to accept.`, { clickableNames: true }),
    );
  }

  /** Drops the invite to `channel`: you joined it, or a new invite replaces it. */
  private endInvite(server: ServerState, channel: string): void {
    server.invites = server.invites?.filter((i) => !this.same(server.id, i.channel, channel));
  }

  /**
   * SETNAME (the setname capability): someone's real name changed. Yours, after a
   * /setname, shows where you are. Another user's shows nothing.
   *
   *   :goose!u@h SETNAME :Goose the Bird -> "Your real name is now Goose the Bird."
   *
   * The echo of your /setname always shows. soju sends a SETNAME in the welcome burst of
   * every login, to tell the client its real name: honk keeps that name and shows
   * nothing. After the burst, another SETNAME shows when it changes the name.
   */
  private onSetname(serverId: string, msg: Message, replayed: boolean): void {
    const realname = msg.params.at(-1);
    if (replayed || realname === undefined || !this.same(serverId, nickOf(msg), this.servers.get(serverId)?.nick)) return;
    const ctrl = this.getControl(serverId);
    const asked = ctrl.asked.answered("realname", this.key(serverId, realname));
    const changed = ctrl.ready && realname !== ctrl.realname;
    ctrl.realname = realname;
    if (!asked && !changed) return;
    this.showReply(serverId, [`Your real name is now ${realname}.`]);
  }

  /**
   * IRCv3 FAIL, WARN and NOTE.
   *
   * A failed CHATHISTORY sends no batch, so its /history request waits for nothing. Its
   * label (on the line, or on a labeled-response batch around it: #44), or without one
   * the target it names, picks the request, so the error goes to the buffer where
   * /history was typed, not the one you switched to since. The history honk fetches on
   * join has no request, so its error goes to the target's buffer. When that buffer is
   * closed, the error goes to the reply target like other errors. honk sends MARKREAD on
   * its own, not because of something you typed, so its FAIL goes to *status, once per
   * connection.
   *   FAIL <command> <code> [<context>...] :<description>
   */
  private onStandardReply(
    serverId: string,
    v: Extract<Known, { type: "standard-reply" }>,
    line: Line,
  ): void {
    if (v.level !== "FAIL") {
      this.pushMessage(
        serverId,
        this.replyTarget(serverId),
        makeMessage("system", describeStandardReply(v.command, v.text)),
      );
      return;
    }
    const params = line.msg.params;
    const command = v.command;
    const description = params.length > 2 ? v.text : "";
    if (command.toUpperCase() === "REGISTER") this.accountRegistrations.failed(serverId);
    // A draft/multiline batch of yours was refused: that Line is "not sent".
    if (command.toUpperCase() === "BATCH") this.outbox.batchRefused(serverId);
    const ctrl = this.getControl(serverId);
    let where = this.replyTarget(serverId);
    if (command.toUpperCase() === "MARKREAD") {
      if (ctrl.markReadFailShown) return;
      ctrl.markReadFailShown = true;
      where = STATUS_BUFFER;
    } else if (command.toUpperCase() === "CHATHISTORY") {
      const target = historyFailTarget(
        params.slice(2, -1),
        (name) =>
          name !== STATUS_BUFFER &&
          (this.hasBuffer(serverId, name) ||
            ctrl.historyRequests.some((r) => r.target === this.key(serverId, name))),
      );
      const failed = takeFailedHistoryRequest(
        ctrl.historyRequests,
        labelOf(line.msg.tags, line.batch),
        target === undefined ? undefined : this.key(serverId, target),
      );
      const buffer = failed?.target ?? target;
      if (failed?.backfill || failed?.backfillTargets) {
        // The backfill shows nothing on screen, its FAILs neither.
        return this.logRecorder?.backfillFailed(serverId, failed.backfill);
      }
      if (params[2]?.toUpperCase() === "TARGETS") {
        // No more pages come. The DMs the earlier pages named, and the ones open on
        // screen, still ask.
        const session = this.liveSession(serverId);
        const lines = this.getControl(serverId).missedTargets?.lines ?? [];
        if (session) this.loadMissedDms(serverId, session, lines);
      } else if (buffer !== undefined && (!failed || failed.fill)) {
        // Not a /history you typed: the Log stops waiting for this History.
        this.logRecorder?.historyFailed(serverId, buffer);
        // The latest History, asked on a JOIN or for a DM, did not come.
        if (!failed) this.noteOfflineFill(serverId, buffer, "failed");
      }
      if (buffer !== undefined && this.hasBuffer(serverId, buffer)) where = buffer;
    }
    this.pushMessage(serverId, where, makeMessage("error", describeStandardReply(command, description)));
  }

  /** A numeric reply. `args` are its params after your nick. */
  private onNumericLine(serverId: string, conn: Connection, code: string, args: readonly string[]): void {
    // MONITOR: a DM's nick, or your own nick to take back, is online, offline, or did not
    // fit in the list (args[1]). The
    // server sends these at any time, so they come before an asked reply's follow-up check.
    if (code === "730" || code === "731") {
      const changes = conn.monitor.status(code === "730" ? "online" : "offline", args[0] ?? "");
      for (const change of changes) {
        if (change.self) this.regain(conn);
        else this.showPresence(serverId, change);
      }
      return;
    }
    if (code === "734") return conn.monitor.listFull(args[1] ?? "");
    // honk's own NICK to take your nick back was refused, such as when someone took it
    // first. Nothing shows, and the next 731 tries again.
    // A typed /nick ends the wait, so this refusal answers honk's NICK.
    if (conn.regainAsked && NICK_REFUSALS.has(code)) {
      conn.regainAsked = false;
      return;
    }
    const ctrl = this.getControl(serverId);
    const session = conn.session;
    ctrl.asked.numeric();
    const list = modeListReply(code);
    if (list) return this.onModeListReply(serverId, session, list.kind, list.end, args);
    switch (code) {
      case "005":
        return this.onIsupport(serverId, session, args);
      // The answer to LIST goes to the Channel list, never to a Buffer.
      case "321":
        return this.channelLists.start(serverId);
      case "322":
        return this.channelLists.entry(serverId, args[0] ?? "", Number(args[1]) || 0, args[2] ?? "");
      case "323":
        return this.channelLists.end(serverId);
      case "263":
        // "263 LIST :... try again": the server is busy. A 263 for another command shows as before.
        if (args[0]?.toUpperCase() === "LIST") return this.channelLists.refused(serverId);
        break;
      case "301":
        return this.onAway(serverId, args[0], args[1]);
      // The answers to your AWAY: 305 you are back, 306 you are away.
      case "305":
      case "306":
        return this.onOwnAway(serverId, code === "306");
      // A WHOIS reply runs from 311 to 318. Tracked by the reply itself, so a /raw WHOIS works the same.
      case "311": {
        const [nick = "", username, host, , realname] = args;
        const key = this.key(serverId, nick);
        ctrl.pendingWhois.add(key);
        ctrl.whois.set(key, { ...ctrl.whois.get(key), nick, username, host, realname });
        return;
      }
      case "312":
        // In a WHOWAS reply: the server they were on.
        if (this.inWhowas(serverId, args[0])) return ctrl.asked.collect("whowas", this.key(serverId, args[0] ?? ""), [code, ...args]);
        return this.addWhois(serverId, args[0], { server: args[1], serverInfo: args[2] });
      case "330":
        // "bob bob :was logged in as": in a WHOWAS reply, the account they used. In a
        // WHOIS reply it is one more line, below.
        if (this.inWhowas(serverId, args[0])) return ctrl.asked.collect("whowas", this.key(serverId, args[0] ?? ""), [code, ...args]);
        break;
      case "313":
        return this.addWhois(serverId, args[0], { operator: args[1] });
      case "317":
        return this.addWhois(serverId, args[0], { idle: parseInt(args[1] ?? "", 10) });
      case "319": {
        // A long channel list comes in several 319 lines.
        const before = ctrl.whois.get(this.key(serverId, args[0] ?? ""))?.channels ?? [];
        const channels = (args[1] ?? "").split(" ").filter(Boolean);
        return this.addWhois(serverId, args[0], { channels: [...before, ...channels] });
      }
      case "318": {
        const key = this.key(serverId, args[0] ?? "");
        ctrl.pendingWhois.delete(key);
        const info = ctrl.whois.get(key);
        ctrl.whois.delete(key);
        if (info) this.showReply(serverId, whoisLines(info));
        return;
      }
      case "331":
      case "332": {
        const channel = args[0] ?? "";
        const key = this.key(serverId, channel);
        const asked = ctrl.asked.answered("topic", key);
        if (asked && code === "332") ctrl.asked.expectNext("topic", key);
        const joined = ctrl.topicOnJoin.delete(key);
        const topic = code === "332" ? (args[1] ?? "") : "";
        if (this.membership.topicReply(serverId, channel, topic, { asked, joined })) return;
        // No buffer. A channel you closed: the topic that follows a JOIN sent just before.
        if (ctrl.left.has(key)) return;
        // A channel you are not in (/raw TOPIC #other): say it where you are.
        const text = topic ? `Topic of ${channel}: ${topic}` : `${channel} has no topic.`;
        return void this.pushMessage(serverId, this.replyTarget(serverId), makeMessage("system", text));
      }
      case "333": {
        // "#honk alice!a@host 1764338580": the topic on join leaves it out, as before.
        const [channel = "", who = "", setAt = ""] = args;
        if (ctrl.asked.isNext("topic", this.key(serverId, channel))) this.membership.topicSetBy(serverId, channel, who, setAt);
        return;
      }
      case "324": {
        // "#honk +nt", or "#honk +lk 50 key". Only one you asked for shows: a bouncer
        // sends one unasked when it joins the channel again.
        const [channel = "", ...modes] = args;
        const key = this.key(serverId, channel);
        if (!ctrl.asked.answered("modes", key)) return;
        ctrl.asked.expectNext("modes", key);
        return this.membership.modesReply(serverId, channel, modes, this.replyTarget(serverId));
      }
      case "329": {
        // "#honk 1764338580", right after the 324 you asked for.
        const [channel = "", createdAt = ""] = args;
        if (!ctrl.asked.isNext("modes", this.key(serverId, channel))) return;
        return this.membership.createdReply(serverId, channel, createdAt, this.replyTarget(serverId));
      }
      case "341": {
        // "bob #honk" (RFC 2812 has "#honk bob"): the server sent your /invite. It shows
        // in that channel, if open.
        const [first = "", second = ""] = args;
        const [channel, nick] = isChannelName(first, this.chantypes(serverId)) ? [first, second] : [second, first];
        const where = this.replyWhere(serverId, channel);
        return void this.pushMessage(serverId, where, makeMessage("system", `Invited ${nick} to ${channel}.`));
      }
      case "353":
        // "= #honk :@alice +bob"
        conn.users.namesReply(args[1] ?? "", args[2] ?? "");
        return;
      case "366": {
        // A server sends no 331 for a channel with no topic, so the JOIN's ask ends here.
        const channel = args[0] ?? "";
        const key = this.key(serverId, channel);
        ctrl.topicOnJoin.delete(key);
        // The NAMES of a JOIN only fills the user list. One you asked for (/names) also shows.
        const asked = ctrl.asked.answered("names", key);
        const reply = this.membership.endOfNames(conn.users, channel, asked);
        if (asked) this.showReply(serverId, [namesLine(channel, reply)], this.replyWhere(serverId, channel));
        return;
      }
      // A WHO reply: a 352 per person, then 315. Only one you asked for shows.
      case "352": {
        const row = whoRow(args, session.isupport.prefixSymbols, session.isupport.botFlag);
        this.onWhoRow(serverId, conn, row);
        ctrl.whoRows.push(row);
        return;
      }
      // A WHOX reply. Only the WHO honk sends after a join asks for one: see whoQuery.
      case "354": {
        const row = whoxRow(args, session.isupport.prefixSymbols, session.isupport.botFlag);
        // Another token: someone's /raw WHO. It shows as any other reply.
        if (!row) break;
        this.onWhoRow(serverId, conn, row);
        // As a 352: the 315 after it may answer a /who of yours for the same channel.
        ctrl.whoRows.push(row);
        return;
      }
      case "315": {
        const mask = args[0] ?? "";
        const rows = ctrl.whoRows;
        ctrl.whoRows = [];
        if (ctrl.asked.answered("who", this.key(serverId, mask))) {
          this.showReply(serverId, whoLines(mask, rows), this.replyWhere(serverId, mask));
        }
        return;
      }
      // A WHOWAS reply: a 314 per time the nick was seen, each with a 312, then 369.
      // Only one you asked for is kept, and shows.
      case "314":
        return ctrl.asked.collect("whowas", this.key(serverId, args[0] ?? ""), [code, ...args]);
      case "369": {
        // After a 406 (no record of the nick), the ask has ended and the error said it.
        const nick = args[0] ?? "";
        const replies = ctrl.asked.take("whowas", this.key(serverId, nick));
        if (replies) this.showReply(serverId, whowasLines(nick, whowasEntries(replies)));
        return;
      }
      case "375":
        ctrl.motd = [];
        return;
      case "372": {
        // An empty line is left out (a server's "- " is not empty).
        const text = args[0] ?? "";
        if (text.trim()) ctrl.motd.push(text);
        return;
      }
      case "376":
        this.endOfMotd(serverId);
        this.settleCasemapping(serverId);
        return;
      case "422":
        // No MOTD. Only an answer to /motd says so: many servers have none.
        if (!ctrl.motdAsked) break;
        ctrl.motdAsked = false;
        return void this.pushMessage(serverId, this.replyTarget(serverId), makeMessage("system", "The server has no message of the day."));
      case "221": {
        // "+iwx": your user modes. A login or a Bouncer may send it unasked: that one goes to *status.
        const server = this.servers.get(serverId);
        if (!server) return;
        server.userModes = userModesOf(args[0] ?? "");
        const asked = ctrl.asked.answered("modes", this.key(serverId, server.nick));
        const where = asked ? this.replyTarget(serverId) : STATUS_BUFFER;
        return void this.pushMessage(serverId, where, makeMessage("system", userModesReplyText(server.userModes)));
      }
      case "396":
        // "user/goose :is now your hidden host": the host others see now.
        if (!args[0]) return;
        return void this.pushMessage(serverId, STATUS_BUFFER, makeMessage("system", hiddenHostText(args[0])));
      case "900": {
        // Logged in: worth saying, since a wrong password stops honk.
        const account = args[1];
        if (account) {
          this.pushMessage(serverId, STATUS_BUFFER, makeMessage("system", `Logged in to the account ${account}.`));
        }
        return;
      }
    }
    // The layer handles these at login, and a ban at any time: its event, or the end of
    // the attempt, says it instead.
    if (code === "465" || (!ctrl.registered && LOGIN_NUMERICS.has(code))) return;
    // ":srv 470 goose #old #new :Forwarding": your nick first, the text last.
    const subject = args.slice(0, -1);
    const text = args.at(-1) ?? "";
    // An error honk has no words for, such as "417 :Input line was too long", shows the
    // server's text, keyed by its number.
    const name = ERROR_NUMERICS[code] ?? (isErrorNumeric(code) ? code : undefined);
    if (name) {
      // "403 #gone :No such channel" answers a /topic too.
      // Not a success such as 711 (a knock went out): it fails no request.
      if (args[0] && replyKind(name) === "error") ctrl.asked.failed(this.key(serverId, args[0]));
      return this.onNumeric(serverId, name, subject, text);
    }
    if (!ctrl.registered || QUIET_NUMERICS.has(code)) return;
    // Any other reply between 311 and 318, such as 330 (logged in as) or 671 (uses TLS),
    // is one more WHOIS line.
    const whoisKey = this.key(serverId, args[0] ?? "");
    if (ctrl.pendingWhois.has(whoisKey)) {
      // "335 ci :is a Bot": ci is a bot (#378).
      if (code === "335" && args[0]) this.conns.get(serverId)?.users.markBot(args[0]);
      const details = ctrl.whois.get(whoisKey)?.details ?? [];
      const line = whoisDetail(code, args);
      if (!details.includes(line)) this.addWhois(serverId, args[0], { details: [...details, line] });
      return;
    }
    // Any other reply inside a WHOWAS reply, such as 338 (the real host): honk words only
    // the 312 and the 330, and a line on its own would split the block.
    if (this.inWhowas(serverId, args[0])) return;
    // Any other reply, such as "391 irc.lab :Tuesday December 1 2026" to a /raw TIME.
    const described = describeErrorReply(code, subject, text);
    if (described !== null) this.pushMessage(serverId, this.replyTarget(serverId), makeMessage("system", described));
  }

  /**
   * 367 and 368, and the same pair of the other lists (see modeLists.ts): an entry of a
   * list you asked for, or its end, which shows the whole list. A list you did not ask
   * for shows nothing.
   */
  private onModeListReply(serverId: string, session: Session, kind: ModeListKind, end: boolean, args: readonly string[]): void {
    const asked = this.getControl(serverId).asked;
    const channel = args[0] ?? "";
    const key = this.key(serverId, channel);
    if (!end) return asked.collect(kind, key, args);
    const kept = asked.take(kind, key);
    if (!kept) return;
    const entries = kept.map((params) => parseModeListEntry(kind, params));
    const where = this.replyWhere(serverId, channel);
    for (const text of modeListLines(kind, channel, session.isupport, entries)) this.pushMessage(serverId, where, makeMessage("system", text));
  }

  /**
   * 376: the MOTD is complete. A MOTD the same as the last one this server sent, as a
   * Bouncer sends each time honk opens, shows as one line. /motd shows it all, where you
   * typed it.
   */
  private endOfMotd(serverId: string): void {
    const ctrl = this.getControl(serverId);
    const lines = ctrl.motd;
    const asked = ctrl.motdAsked;
    ctrl.motd = [];
    ctrl.motdAsked = false;
    if (lines.length === 0) return;
    const hash = motdHash(lines);
    const unchanged = this.motds?.get(serverId) === hash;
    if (unchanged && !asked) {
      this.pushMessage(serverId, STATUS_BUFFER, makeMessage("system", unchangedMotdText(lines.length)));
      return;
    }
    if (!unchanged) this.motds?.set(serverId, hash);
    const where = asked ? this.replyTarget(serverId) : STATUS_BUFFER;
    for (const text of lines) this.pushMessage(serverId, where, makeMessage("system", text));
  }

  /**
   * One row of a WHO reply, the one honk sends after a join or one you asked for: the
   * user list learns who is away and who is a bot. The away flag counts only with
   * away-notify, which keeps it up to date: without it, nothing would say when they
   * come back. Your own away state is server.away, which 305 clears: your row is not kept.
   */
  private onWhoRow(serverId: string, conn: Connection, row: WhoRow): void {
    const mine = this.same(serverId, row.nick, this.servers.get(serverId)?.nick);
    if (conn.session.caps.has("away-notify") && !mine) conn.users.setAway(row.nick, row.away);
    if (row.bot) conn.users.markBot(row.nick);
    this.emit();
  }

  /**
   * 305 or 306: the server took your AWAY. One short line says so, with the text you
   * gave, and the status bar shows it (server.away):
   *
   *   /away lunch -> "You are away: lunch."
   *   /away       -> "You are back."
   */
  private onOwnAway(serverId: string, away: boolean): void {
    const server = this.servers.get(serverId);
    if (!server) return;
    const ctrl = this.getControl(serverId);
    const asked = ctrl.awayAsked;
    ctrl.awayAsked = undefined;
    server.away = away ? asked || server.away || "" : undefined;
    const text = !away ? "You are back." : server.away ? `You are away: ${server.away}.` : "You are away.";
    this.pushMessage(serverId, this.replyTarget(serverId), makeMessage("system", text));
  }

  /** Shows the lines of a reply to a command, one after the other, in `where`: by default where you are. */
  private showReply(serverId: string, texts: readonly string[], where = this.replyTarget(serverId)): void {
    for (const text of texts) this.pushMessage(serverId, where, makeMessage("system", text));
  }

  /**
   * True while a WHOWAS reply you asked for arrives for `nick`: after its first 314.
   * Then a 312 or a 330 is part of it, not of a WHOIS reply.
   */
  private inWhowas(serverId: string, nick: string | undefined): boolean {
    return Boolean(this.getControl(serverId).asked.kept("whowas", this.key(serverId, nick ?? ""))?.length);
  }

  private addWhois(serverId: string, nick: string | undefined, fields: Partial<WhoisInfo>): void {
    if (!nick) return;
    const whois = this.getControl(serverId).whois;
    const key = this.key(serverId, nick);
    whois.set(key, { ...whois.get(key), nick: whois.get(key)?.nick ?? nick, ...fields });
  }

  /**
   * 301, "alice is away": in a WHOIS reply it goes in the WHOIS lines. Otherwise the
   * server answers a message to someone who is away. It says so on every message, so a
   * DM shows it only when the away text changes.
   */
  private onAway(serverId: string, nick: string | undefined, away: string | undefined): void {
    if (!nick) return;
    const ctrl = this.getControl(serverId);
    const key = this.key(serverId, nick);
    if (ctrl.whois.has(key)) this.addWhois(serverId, nick, { away });
    if (ctrl.pendingWhois.has(key)) return;
    const where = this.replyWhere(serverId, nick);
    const text = away ?? "";
    let shown = ctrl.awayShown.get(key);
    if (!shown) ctrl.awayShown.set(key, (shown = new Map()));
    const whereKey = this.key(serverId, where);
    if (shown.get(whereKey) === text) return;
    shown.set(whereKey, text);
    this.pushMessage(
      serverId,
      where,
      makeMessage("system", text ? `${nick} is away: ${text}` : `${nick} is away.`),
    );
  }

  /**
   * 005. The Session has applied it already, values unescaped (#188). Only the tokens on
   * this line count, as each one says something new.
   */
  private onIsupport(serverId: string, session: Session, args: readonly string[]): void {
    const server = this.servers.get(serverId);
    if (!server) return;
    let modesChanged = false;
    for (const token of args.slice(0, -1)) {
      // "-PREFIX" takes PREFIX away: the Session is back at the default, and so is honk.
      const key = token.split("=")[0]!.replace(/^-/, "").toUpperCase();
      if (key === "NETWORK") {
        const net = session.isupport.get("NETWORK")?.trim();
        if (!net) continue;
        server.networkName = net;
        server.name = net;
        const conn = this.conns.get(serverId);
        if (conn && !conn.networkSaid) {
          conn.networkSaid = true;
          const at = this.endpoint(serverId);
          this.pushMessage(serverId, STATUS_BUFFER, makeMessage("system", networkText(at.host, conn.port ?? at.port, net)));
        }
        this.logRecorder?.setNetwork(serverId, { display: net });
        this.emit();
      } else if (key === "BOUNCER_NETID") {
        // soju's id for the network behind this connection. Part of the Log's key for
        // the Network (ADR 0002).
        this.logRecorder?.setNetwork(serverId, { bouncerNetId: session.isupport.get("BOUNCER_NETID")?.trim() ?? "" });
        // It comes after 001, so a soju without its cap is only known as one now.
        this.noteBouncer(server, session);
      } else if (key === "CASEMAPPING") {
        // Which names the server sees as the same (see nameKey). 005 comes right after
        // 001, before any JOIN or message. onRegistered set the default first.
        server.casemapping = parseCasemapping(session.isupport.get("CASEMAPPING"));
        this.logRecorder?.setNetwork(serverId, { casemapping: server.casemapping });
        this.settleCasemapping(serverId);
        this.emit();
      } else if (key === "CHANTYPES") {
        // Which names are channels: with CHANTYPES=#, "+bob" is a nick (#370).
        server.chantypes = session.isupport.chantypes;
        this.emit();
      } else if (key === "PREFIX" || key === "CHANMODES") {
        modesChanged = true;
      }
    }
    if (modesChanged) {
      // Which mode letters give a rank, and which take an argument: the chat colors a
      // mode line with them. The Log keeps them for the next start.
      server.modeSyntax = { prefix: session.isupport.prefix, chanmodes: session.isupport.chanmodes };
      this.logRecorder?.setNetwork(serverId, { modeSyntax: server.modeSyntax });
      this.emit();
    }
  }

  /** A batch closed: a live draft/multiline message, the DMs you missed (TARGETS), or History. */
  private onBatchEnd(serverId: string, conn: Connection, batch: Batch): void {
    if (batch.type === MULTILINE_BATCH) return this.onMultiline(serverId, batch);
    if (TARGETS_BATCH_TYPES.has(batch.type)) {
      const lines = [...linesOf(batch)].map((l) => l.msg);
      // Only the backfill's TARGETS has a label (see askBackfillTargets).
      const label = labelOf(batch.tags, batch.parent);
      const request = label === undefined ? undefined : takeHistoryRequest(this.getControl(serverId).historyRequests, label, "");
      if (request?.backfillTargets) return this.logRecorder?.backfillTargets(serverId, targetsOf(lines));
      return this.missedTargetsCame(serverId, conn.session, lines);
    }
    this.history.batchEnd(serverId, conn.session, batch);
  }

  /**
   * A live draft/multiline message: one Line, its lines joined (see multilineMessage).
   * One that honk cut short (a limit, a disconnect) shows what came, without its msgid:
   * the whole message from History later must not look like a Replay of the part.
   */
  private onMultiline(serverId: string, batch: Batch): void {
    // One in History is part of its History batch, which comes whole later.
    if (historyOf({ kind: "batch", batch }) || !this.servers.has(serverId)) return;
    const message = multilineMessage(batch);
    if (!message) return;
    // The bot tag, on the BATCH line or on its lines (#378).
    const bot = batch.tags.has("bot") || message.lines[0]?.msg.tags.has("bot") === true;
    const tags = lineTags(message, batch.incomplete ? undefined : message.msgid, bot);
    const v = message.view;
    if (v?.type !== "privmsg" && v?.type !== "notice") return;
    if (bot && v.from && isRecent(tags, Date.now())) this.conns.get(serverId)?.users.markBot(v.from);
    this.hiding(this.ignores(serverId, message.lines[0]?.msg.source, ignoreTypeOf(v.type, v.ctcp)), () => {
      if (v.type === "privmsg") this.chat.privmsg(serverId, v, tags);
      else this.chat.notice(serverId, v, tags);
    });
  }

  /** No PONG in time: the connection is dead even though the socket looks open. See Outbox. */
  private deliveryTimedOut(serverId: string): void {
    const session = this.liveSession(serverId);
    const server = this.servers.get(serverId);
    if (!session || server?.status !== "connected") return;
    this.pushMessage(
      serverId,
      STATUS_BUFFER,
      makeMessage(
        "error",
        `No reply from the server in ${DELIVERY_TIMEOUT_MS / 1000}s. The connection looks dead.`,
      ),
    );
    // Ends the attempt; the Session tries again after its backoff. See onAttemptEnded.
    session.reconnect(LOOKS_DEAD);
  }

  /** The latest History of `target` came, or failed: it may fill its Offline time (#249). */
  private noteOfflineFill(serverId: string, target: string, reply: LatestReply | "failed"): void {
    const server = this.servers.get(serverId);
    const messages = server?.buffers[this.bufferKey(serverId, target)]?.messages ?? [];
    if (server && answerOffline(server, messages, reply)) this.emit();
  }

  /** Nobody is in a channel while the server is offline. */
  private emptyUserLists(serverId: string): void {
    const server = this.servers.get(serverId);
    if (!server) return;
    for (const name of server.bufferOrder) {
      const buf = server.buffers[name];
      if (buf && buf.kind !== "status" && buf.users.length > 0) {
        putBuffer(server, name, { ...buf, users: [] });
      }
    }
  }

  /** The host, port and TLS setting a server connects with. */
  private endpoint(serverId: string): Endpoint & { tls: boolean } {
    const cfg = this.servers.get(serverId)?.config;
    return { host: cfg?.host || serverId, ...resolvePort(cfg ?? {}) };
  }

  /**
   * Shows a numeric reply in plain words (see replies.ts), as an error or, for one that
   * reports something that worked, as a normal line. It goes to the buffer it is
   * about (the channel or DM it names) when that is open, else where you are. A JOIN you
   * asked for on another server (from the omnibox) also shows where you are.
   */
  private showNumericReply(serverId: string, name: string, subject: string[], text: string): void {
    // The bookkeeping runs even for an error that shows nothing.
    const joining = isErrorKind(name, "join") ? subject[0] : undefined;
    const requested = joining ? this.takeRequestedJoin(serverId, joining) : false;
    // The JOIN of a /cycle was refused (+i, +b, a new key): you are out, as after a kick.
    if (joining) {
      const ctrl = this.getControl(serverId);
      const channelKey = this.key(serverId, joining);
      if (ctrl.cycling.has(channelKey)) {
        this.conns.get(serverId)?.users.forget(joining);
        this.onKicked(serverId, joining, ctrl.joinKeys.get(channelKey)?.key);
      }
    }
    if (joining && this.isReopen(serverId, joining)) this.reopenFailed(serverId);
    // A message the server refused: mark that line "not sent" instead of letting the
    // next PONG mark it delivered.
    if (isErrorKind(name, "message") && subject[0]) this.outbox.refused(serverId, subject[0]);
    const described = describeErrorReply(name, subject, text);
    if (described === null) return;
    const about = isErrorKind(name, "nick")
      ? undefined
      : subject.find((word) => word !== STATUS_BUFFER && this.hasBuffer(serverId, word));
    const kind = replyKind(name);
    this.pushMessage(serverId, about ?? this.replyTarget(serverId), makeMessage(kind, described));
    if (requested) this.showInActiveFrom(serverId, kind, described);
  }

  /**
   * Also shows a line from another server where you are, with that server's name in
   * front ("beta: Can't join #x..."). Nothing happens if you are on that server.
   */
  private showInActiveFrom(serverId: string, kind: MessageKind, text: string): void {
    if (!this.active || this.active.serverId === serverId) return;
    const name = this.servers.get(serverId)?.name ?? serverId;
    this.pushMessage(this.active.serverId, this.active.buffer, makeMessage(kind, `${name}: ${text}`));
  }

  /**
   * A numeric reply by name (see ERROR_NUMERICS), or by number for an error with no
   * name. `subject` is the words between your nick and the text.
   */
  private onNumeric(serverId: string, name: string, subject: string[], text: string): void {
    if (name === "err_linkchannel") {
      // "#old is forwarded to #new": the JOIN for #new follows. If you asked for #old,
      // treat it as a request for #new, so the view moves there.
      const [from = "", to = ""] = subject;
      if (to && this.takeRequestedJoin(serverId, from)) {
        this.noteRequestedJoin(serverId, to);
      }
      // The channel to reopen moved too.
      if (to && this.isReopen(serverId, from)) this.reopen = { serverId, buffer: to };
      this.pushMessage(
        serverId,
        this.replyTarget(serverId),
        makeMessage("system", `${from} forwards to ${to}, so you are joining ${to} instead.`),
      );
      return;
    }
    this.showNumericReply(serverId, name, subject, text);
  }

  /** Where replies to a command (errors, WHOIS) go: the active buffer if it is on this server. */
  private replyTarget(serverId: string): string {
    return this.active?.serverId === serverId ? this.active.buffer : STATUS_BUFFER;
  }

  /** Where a reply about `name` shows: its buffer if open, else where you are (replyTarget). */
  private replyWhere(serverId: string, name: string): string {
    return this.hasBuffer(serverId, name) ? name : this.replyTarget(serverId);
  }

  /**
   * At the first ready, loads the Log Lines of the early Buffers again: until
   * 005 the Log did not know a bouncer's network (BOUNCER_NETID) or the casemapping, so
   * a reopened DM read another Network, and came up empty. Other Lines stay after them.
   */
  private reloadEarlyBuffers(serverId: string): void {
    const server = this.servers.get(serverId);
    const ctrl = this.getControl(serverId);
    if (ctrl.wasReady) return;
    ctrl.wasReady = true;
    const names = ctrl.earlyBuffers;
    ctrl.earlyBuffers = [];
    if (!server || names.length === 0) return;
    for (const early of names) {
      const name = this.bufferKey(serverId, early);
      const buf = server.buffers[name];
      if (!buf) continue;
      const others = buf.messages.filter((m) => m.logId === undefined);
      putBuffer(server, name, { ...buf, messages: [...this.logScrollback(serverId, name), ...others] });
    }
    this.emit();
  }

  /** The last Lines of Buffer `name` in the Log, from before this run, as a new Buffer starts. */
  private logScrollback(serverId: string, name: string): ChatMessage[] {
    return this.log ? this.markStored(serverId, name, storedMessages(name, this.shownScrollback(this.log, serverId, name))) : [];
  }

  /**
   * PROTOTYPE e2e: Lines from the Log are plain text by definition (encrypted ones are
   * never logged), so in a DM that must stay encrypted they get the warning too.
   */
  private markStored(serverId: string, name: string, lines: ChatMessage[]): ChatMessage[] {
    if (!this.secure.required(serverId, name)) return lines;
    return lines.map((m) => (m.kind === "message" || m.kind === "action" || m.kind === "notice" ? { ...m, unencrypted: true } : m));
  }

  /**
   * Up to `limit` Lines of Buffer `name` from the Log, as Log.scrollback reads them, but
   * without the Lines of people you ignore (#361). The Log keeps only their nick, so an
   * entry for a host hides nothing here. Older pages are read until `limit` Lines are
   * found or the Log has no more, so a run of ignored Lines does not end the scrollback.
   */
  private shownScrollback(log: Log, serverId: string, name: string, before?: LineCursor, limit = SCROLLBACK_LINES): StoredLine[] {
    const first = log.scrollback(serverId, name, before, limit);
    if (this.ignoreList(serverId).length === 0) return first;
    // A Line of yours under an older nick is still yours.
    const shown = (rows: StoredLine[]) => rows.filter((r) => r.self || !this.ignores(serverId, r.nick, ignoreTypeOf(r.kind)));
    let rows = first;
    // Newest page first; flattened oldest first at the end.
    const pages = [shown(rows)];
    let count = pages[0]!.length;
    while (count < limit && rows.length === limit) {
      rows = log.scrollback(serverId, name, { time: rows[0]!.time, id: rows[0]!.id }, limit);
      pages.push(shown(rows));
      count += pages.at(-1)!.length;
    }
    return pages.reverse().flat().slice(-limit);
  }

  /**
   * The buffer `name`, opened if it is not open yet. A line from the server opens a
   * channel's buffer only while you are in the channel, so a line that comes just
   * after you closed it does not bring it back. `asked`: you asked for it (/msg #rust).
   */
  private ensureBuffer(
    serverId: string,
    name: string,
    kind: BufferKind = bufferKindFor(name, this.chantypes(serverId)),
    asked = false,
  ): BufferState | null {
    const server = this.servers.get(serverId);
    if (!server) return null;
    const existing = server.buffers[this.bufferKey(serverId, name)];
    if (existing) return existing;
    const session = this.conns.get(serverId)?.session;
    if (kind === "channel" && !asked && session && !session.isIn(name)) return null;
    // Only an accepted DCC chat opens one (openDccChat), never a line from the server.
    if (kind === "dcc" && !asked) return null;

    const buf = createBuffer(name, kind);
    // A new Buffer starts with its last Lines from the Log, from before this run.
    if (this.log && viaServer(kind)) {
      buf.messages = this.logScrollback(serverId, name);
      const ctrl = this.getControl(serverId);
      if (!ctrl.wasReady && !ctrl.registered) ctrl.earlyBuffers.push(name);
    }
    addBuffer(server, buf);
    if (kind === "dm") this.syncMonitor(serverId);
    return buf;
  }

  /**
   * Up to `limit` Lines from the Log before the first of `messages`. A Line that did
   * not come from the Log (live, or History) has no row id, so the page includes the
   * Lines of its time, and the ones `messages` has already are dropped as Replays:
   *
   *   screen: z (live, 21:35:07)     Log: x, y, z (21:35:07)     -> x, y
   */
  private olderFromLog(
    serverId: string,
    name: string,
    messages: ChatMessage[],
    limit: number,
  ): ChatMessage[] {
    const before = oldestCursor(messages)!;
    const older = this.markStored(serverId, name, storedMessages(name, this.shownScrollback(this.log!, serverId, name, before, limit)));
    if (messages[0]!.logId !== undefined) return older;
    // Only Lines near that time can match.
    const kept = messages.filter((m) => m.timestamp <= before.time + LOCAL_CLOCK_WINDOW_MS);
    const batch = new HistoryBatch();
    return older.filter(
      (m) => checkReplay(kept, { ...m, isHistory: true }, batch).type === "new",
    );
  }

  /**
   * A search hit in its real Buffer (#119): switches to the open Buffer that holds the
   * Log's Line `line`, loading older pages from the Log until the Buffer has it, and
   * returns that Buffer's key and the id of the Line on screen. Undefined for a Buffer
   * that is not open, or a Line with more Lines after it than a Buffer holds
   * (MAX_MESSAGES_WITH_HISTORY): the caller shows the Context view instead. A Buffer
   * never drops its newest Lines to make room.
   *
   *   hit in #rust, 1200 Lines after it  -> older pages load, #rust shows, the Line's id
   *   hit in #rust, 9000 Lines after it  -> undefined, the Buffer as it was
   */
  openLogLine(serverId: string, bufferName: string, line: StoredLine): { buffer: string; lineId: string } | undefined {
    const at = this.logBuffer(serverId, bufferName);
    if (!at) return undefined;
    const { log, server, name } = at;
    const hit = storedMessages(name, [line])[0]!;
    // loadOlder puts a new array in the Buffer, so read it again after each page.
    const messages = () => server.buffers[name]!.messages;
    const find = () =>
      messages().find((m) => (m.logId !== undefined ? m.logId === line.id : sameLine(m, hit)))?.id;
    // Older pages only while the hit is older than the Buffer's oldest Line: a hit that
    // should be there and does not match never comes from an older page.
    const olderThanBuffer = () => {
      const oldest = oldestCursor(messages());
      return oldest !== undefined && isBefore(line, oldest);
    };
    let id = find();
    if (id === undefined) {
      if (!olderThanBuffer() || log.linesAfter(line.id, MAX_MESSAGES_WITH_HISTORY) >= MAX_MESSAGES_WITH_HISTORY) {
        return undefined;
      }
      do {
        if (this.loadOlder(serverId, name) === 0) break;
        id = find();
      } while (id === undefined && olderThanBuffer());
    }
    if (id === undefined) return undefined;
    this.setActive(serverId, name);
    return { buffer: name, lineId: id };
  }

  /** The open Buffer `bufferName` when honk keeps a Log and the Buffer can load from it. */
  private logBuffer(serverId: string, bufferName: string) {
    const server = this.servers.get(serverId);
    const name = this.bufferKey(serverId, bufferName);
    const buf = server?.buffers[name];
    if (!this.log || !server || !buf || !viaServer(buf.kind)) return undefined;
    return { log: this.log, server, name, buf };
  }

  /**
   * Loads up to SCROLLBACK_LINES Lines from the Log that are older than the oldest one
   * Buffer `bufferName` holds, and puts them at its top. Returns how many came. The
   * chat pane calls it when you scroll to the top. A Buffer holds at most
   * MAX_MESSAGES_WITH_HISTORY Lines: the limit is on memory, and the Log keeps the rest.
   */
  loadOlder(serverId: string, bufferName: string): number {
    const at = this.logBuffer(serverId, bufferName);
    // An empty Buffer was cleared with /clear, or has nothing to scroll.
    if (!at || at.buf.messages.length === 0) return 0;
    const { server, name, buf } = at;
    const room = Math.min(SCROLLBACK_LINES, MAX_MESSAGES_WITH_HISTORY - buf.messages.length);
    if (room <= 0) {
      if (!buf.scrollbackFull) {
        putBuffer(server, name, { ...buf, scrollbackFull: true });
        this.emit();
      }
      return 0;
    }
    const older = this.olderFromLog(serverId, name, buf.messages, room);
    if (older.length === 0) return 0;
    const messages = [...older, ...buf.messages];
    const messageLimit = Math.max(buf.messageLimit ?? MAX_MESSAGES, messages.length);
    putBuffer(server, name, { ...buf, messages, messageLimit });
    this.emit();
    return older.length;
  }

  /**
   * The key of the buffer called `name`, ignoring case (IRC nicks and channels are
   * case-insensitive), or `name` itself if there is none yet.
   */
  private bufferKey(serverId: string, name: string): string {
    const server = this.servers.get(serverId);
    return server ? bufferKey(server, name) : name;
  }

  private hasBuffer(serverId: string, name: string): boolean {
    const server = this.servers.get(serverId);
    return server !== undefined && hasBuffer(server, name);
  }

  /** If Buffer `from` of this server is on screen, `to` is now. */
  private moveActive(serverId: string, from: string, to: string): void {
    if (this.active?.serverId === serverId && this.active.buffer === from) {
      this.active = { serverId, buffer: to };
    }
  }

  /**
   * Buffer `from` of this server is now `to` (renamed, or merged into it), or is gone
   * (`to` undefined): what names it by its key follows. The screen goes to *status for
   * a gone one, and its pin goes away.
   */
  private bufferKeyChanged(serverId: string, from: string, to: string | undefined): void {
    this.moveActive(serverId, from, to ?? STATUS_BUFFER);
    // A renamed Buffer copied its typing list, which Typing knows under the old key.
    this.typing.clearBuffer(serverId, from);
    if (to !== undefined) this.typing.clearBuffer(serverId, to);
    this.pins = to === undefined ? withoutPin(this.pins, serverId, from) : renamedPin(this.pins, serverId, from, to);
    if (to !== undefined) this.readMarkerTracker.rename(serverId, from, to);
    // The next /history of a Buffer opened under that name asks from its own Lines.
    this.getControl(serverId).historyEdges.delete(this.key(serverId, from));
    this.syncMonitor(serverId);
  }

  /**
   * The server renamed channel `from` to `to`. Its Log rows move to the new name. If the
   * config names `from` (or a name that became `from`), honk joins `to` in its place from
   * now on, also after a restart.
   */
  private onChannelRenamed(serverId: string, from: string, to: string): void {
    // You are in `to` now, even if you closed a channel of that name before.
    this.getControl(serverId).left.delete(this.key(serverId, to));
    const fold = this.foldFor(serverId);
    const configured = this.servers.get(serverId)?.config.channels ?? [];
    const before = this.channelRenames.get(serverId) ?? {};
    let renames = withRename(before, from, to, fold);
    if (!configured.some((name) => fold(name) === fold(from))) renames = withoutRename(renames, from, fold);
    this.channelRenames.set(serverId, renames);
    this.logRecorder?.rename(serverId, from, to);
    // honk never edits the config, so it says which names there now mean another channel.
    for (const name of configured) {
      const now = renamedName(renames, name, fold);
      if (fold(now) === fold(name) || fold(now) === fold(renamedName(before, name, fold))) continue;
      this.pushMessage(serverId, STATUS_BUFFER, makeMessage("system", configRenameHint(name, now)));
    }
  }

  /**
   * Renames a buffer (a DM after a nick change, a renamed channel). Does nothing if `to`
   * already exists.
   * A pin follows it and keeps its place.
   */
  private renameBuffer(serverId: string, from: string, to: string): void {
    // A nick can't become a DCC chat's name ("=bob"), nor a DCC chat a DM.
    if (isDccName(from) || isDccName(to)) return;
    const server = this.servers.get(serverId);
    const old = server && renameBuffer(server, from, to);
    if (old === undefined) return;
    this.secure.rename(serverId, from, to);
    this.bufferKeyChanged(serverId, old, to);
    this.emit();
  }

  /** Merges Buffer `from` into Buffer `into` and removes `from`. See mergeBuffers. */
  private mergeBuffer(serverId: string, from: string, into: string): void {
    if (isDccName(from) || isDccName(into)) return;
    const server = this.servers.get(serverId);
    const merged = server && mergeBuffers(server, from, into);
    if (!merged) return;
    this.secure.rename(serverId, from, into);
    this.bufferKeyChanged(serverId, merged.from, merged.into);
    this.emit();
  }

  /** Removes a buffer, and its pin: a channel you left or closed is no longer pinned. */
  private removeBuffer(serverId: string, bufferName: string): void {
    const server = this.servers.get(serverId);
    const removed = server && removeBuffer(server, bufferName);
    if (removed === undefined) return;
    this.bufferKeyChanged(serverId, removed, undefined);
    this.emit();
  }

  /** You were kicked from `channel`. A channel you closed stays closed; an open one is marked. */
  private onKicked(serverId: string, channel: string, joinKeyword: string | undefined): void {
    const ctrl = this.getControl(serverId);
    const channelKey = this.key(serverId, channel);
    ctrl.cycling.delete(channelKey);
    // Kept here, not in the Session: a new Session (a changed config) starts empty.
    if (joinKeyword !== undefined) ctrl.joinKeys.set(channelKey, { name: channel, key: joinKeyword });
    else ctrl.joinKeys.delete(channelKey);
    const server = this.servers.get(serverId);
    const key = this.bufferKey(serverId, channel);
    const buf = server?.buffers[key];
    if (!server || !buf) return;
    putBuffer(server, key, { ...buf, kicked: true });
    this.emit();
  }

  /**
   * You closed a channel or DM (/close, /part, Alt+W). It leaves the screen at once, and
   * the buffer above it in the sidebar takes its place on screen:
   *
   *   *status  #honk  [#rust]  erin   -> close #rust ->   *status  [#honk]  erin
   *
   * A channel is also left: honk sends PART with `reason` when connected, and a
   * reconnect does not join it again. A DM is only closed here; the next line from
   * that person opens it again. A pinned one is no longer pinned. *status never closes.
   */
  close(serverId: string, name: string, reason = ""): void {
    const server = this.servers.get(serverId);
    const key = this.bufferKey(serverId, name);
    const buf = server?.buffers[key];
    if (!server || !buf || buf.kind === "status") return;
    if (buf.kind === "channel") this.leave(serverId, buf.name, reason);
    if (buf.kind === "dcc") this.dcc.chatIn(serverId, key)?.close();
    // Switch first, as a click would: the buffer you land on is read, and loses its badge.
    if (this.active?.serverId === serverId && this.active.buffer === key) {
      const order = this.screenOrder();
      const at = pinIndex(order, serverId, key);
      const next = order[at - 1] ?? order[at + 1] ?? { serverId, buffer: STATUS_BUFFER };
      this.setActive(next.serverId, next.buffer);
    }
    this.removeBuffer(serverId, key);
  }

  /**
   * Closes a server for this run (/close in its *status): honk sends QUIT if it is
   * connected, and the server leaves the sidebar with its buffers. The *status of the
   * server above it (or below) comes on screen; after the last one, the welcome screen.
   * A server from the config comes back at the next start, with its DMs, and so does a
   * remembered one, unless `forget` (a typed /close) forgets it. Alt+W and a middle click
   * never forget. Returns false if there is no such server.
   */
  closeServer(serverId: string, forget = false): boolean {
    const server = this.servers.get(serverId);
    if (!server) return false;
    // Kept, so a /connect to its host brings it back as it was (see reopenServer), and
    // with the channels it should be in, which rememberedServers saves.
    const { added } = this.getControl(serverId);
    const stayOff = this.savedStayOff(serverId);
    const forgotten = forget && added === "remembered";
    // A link's nick goes with it: what comes back is what honk saves.
    const config = { ...server.config, nick: this.savedNick(serverId, server), channels: this.wantedChannels(serverId, server, true) };
    this.closedServers.set(serverId, { config, dms: dmNames(server), added, forgotten, stayOff });
    this.dcc.closeServer(serverId);
    // What /disconnect does, but quietly: the buffers it would write to are going away.
    this.logRecorder?.connectionLost(serverId);
    this.forgetPendingRequests(serverId);
    this.accountRegistrations.forget(serverId);
    this.outbox.drop(serverId);
    this.typing.reset(serverId);
    this.closeConnection(serverId, "Leaving"); // QUIT, when connected
    const at = this.serverOrder.indexOf(serverId);
    this.removeServer(serverId);
    if (this.serverOrder.length === 0) this.chosenNick = server.nick;
    if (this.active?.serverId === serverId) {
      // Nothing of the closed server is read or marked on the way out.
      this.active = null;
      const next = this.serverOrder[at - 1] ?? this.serverOrder[at];
      if (next) this.setActive(next, STATUS_BUFFER);
    }
    // Said where you are: the closed server's *status is gone. After the last server,
    // on the welcome screen.
    if (forgotten) this.addNoticeHere(forgotText(server.config.host));
    this.emit();
    return true;
  }

  /**
   * Whether a remembered server is saved as off. While a link is in charge (see addServer),
   * what was saved: the link, or a reconnect after sleep, connects it for this run only.
   */
  private savedStayOff(serverId: string): boolean {
    const ctrl = this.getControl(serverId);
    return ctrl.linkOnly ? !ctrl.linkOnly.savedConnect : ctrl.stayOff;
  }

  /** The nick to save for a remembered server: not the one a link named. */
  private savedNick(serverId: string, server: ServerState): string {
    return this.getControl(serverId).linkOnly?.savedNick ?? server.config.nick;
  }

  /** Joins these channels with these keys, by name, until honk is in them (#319). */
  private useKeys(serverId: string, keys: Readonly<Record<string, string>> = {}): void {
    const joinKeys = this.getControl(serverId).joinKeys;
    const session = this.liveSession(serverId);
    for (const [name, key] of Object.entries(keys)) {
      // Already in it: no JOIN comes to clear the key, and the Session has its own.
      if (!session?.isIn(name)) joinKeys.set(this.key(serverId, name), { name, key });
    }
  }

  /**
   * The channels of a link on the command line, which a web page may have chosen: each
   * one honk does not join anyway (the config's, or remembered) opens, on screen, and
   * waits for Enter there to join, with its key (see BufferState.joinOnEnter).
   *
   *   honk ircs://irc.libera.chat/#trap -> #trap: "Press Enter to join #trap on Libera."
   */
  waitToJoin(serverId: string, channels: readonly string[], keys?: Readonly<Record<string, string>>): void {
    const server = this.servers.get(serverId);
    if (!server) return;
    this.useKeys(serverId, keys);
    const joinsAnyway = new Set(this.wantedChannels(serverId, server, true).map((name) => this.key(serverId, name)));
    const waiting: string[] = [];
    for (const name of channels) {
      const key = this.key(serverId, name);
      // Once each: a link may name a channel twice.
      if (joinsAnyway.has(key)) continue;
      joinsAnyway.add(key);
      waiting.push(name);
    }
    for (const name of waiting) {
      const buf = this.ensureBuffer(serverId, name, "channel", true);
      if (!buf) continue;
      putBuffer(server, this.bufferKey(serverId, name), { ...buf, joinOnEnter: true });
      this.pushMessage(serverId, name, makeMessage("system", joinOnEnterText(name, server.name)));
    }
    if (waiting[0]) this.setActive(serverId, waiting[0]);
    // The config joins it anyway: it shows once it joins, not the buffer of the last run.
    else if (channels[0]) this.reopen = { serverId, buffer: channels[0] };
  }

  /**
   * Enter on an empty line in a channel from a link (see waitToJoin): you want it now.
   * Connected, honk sends /join, and the JOIN ends the wait, so a refused join still
   * waits. Else the login joins it, as an open channel buffer.
   */
  private joinOnEnter(): void {
    if (!this.active) return;
    const { serverId, buffer } = this.active;
    const server = this.servers.get(serverId);
    const buf = server?.buffers[buffer];
    if (!server || !buf?.joinOnEnter) return;
    if (this.liveSession(serverId)) return void this.commands.run("join");
    putBuffer(server, buffer, { ...buf, joinOnEnter: false });
    this.emit();
  }

  /**
   * /connect to the host (and port, if given) of a server closed in this run: it comes
   * back with its config (SASL, channels, id) and its DMs, on screen. The caller
   * connects it. A nick, if given, replaces the config's, and `channels` join the
   * config's. Returns its id, or undefined if no closed server matches.
   */
  reopenServer(target: ConnectTarget): string | undefined {
    const found = serversFor(this.closedServers, target, ([, closed]) => closed.config)[0];
    if (!found) return undefined;
    const [id, { config, dms, added, forgotten }] = found;
    this.closedServers.delete(id);
    const { nick, channels } = target;
    const joins = mergeChannels(config.channels, channels);
    // A server you added, closed (which forgot it), and brought back is remembered again at
    // its login. One from a link stays a link's: closing it does not make it yours.
    const back = { ...config, ...(nick ? { nick } : {}), channels: joins, autoConnect: false };
    this.addServer(back, dms, undefined, added === "remembered" && forgotten ? "new" : added);
    for (const c of channels) this.noteRequestedJoin(id, c);
    this.setActive(id, STATUS_BUFFER);
    return id;
  }

  /**
   * Pins a server's certificate from a command, /trust or /connect -fingerprint, by the
   * rule in trust.ts. A new pin is said in the server's *status; a refusal is the
   * caller's to say. It does not connect.
   */
  trust(serverId: string, fingerprint: string): Pinning {
    const server = this.servers.get(serverId);
    if (!server) return { kind: "refused", text: "That server is gone." };
    const keep = pinKeep(this.getControl(serverId).added, server.config);
    const pinning = pinByCommand(server.config, fingerprint, { fromCommand: this.pinnedByCommand.has(serverId), keep });
    if (pinning.kind === "set") {
      server.config = pinning.config;
      this.pinnedByCommand.add(serverId);
      this.pushMessage(serverId, STATUS_BUFFER, makeMessage("system", pinning.text));
    }
    return pinning;
  }

  /**
   * Closes a buffer the way one key or click may (Alt+W, the sidebar's close mark, a
   * middle click): see canCloseSoftly. Returns false if it did not close it.
   */
  closeSoftly(serverId: string, name: string): boolean {
    const server = this.servers.get(serverId);
    const buf = server?.buffers[this.bufferKey(serverId, name)];
    if (!server || !buf || !canCloseSoftly(server, buf, this.isPinned(serverId, buf.name))) return false;
    if (buf.kind === "status") return this.closeServer(serverId);
    this.close(serverId, name);
    return true;
  }

  /**
   * Alt+W: closes the buffer on screen if closeSoftly may, or says how to close a
   * connected server. A Pinned buffer stays, with no word: /close closes it.
   */
  closeActive(): void {
    const active = this.active;
    const server = active && this.servers.get(active.serverId);
    if (!active || !server || this.closeSoftly(active.serverId, active.buffer)) return;
    if (this.isPinned(active.serverId, active.buffer)) return;
    if (!isOnline(server)) return void this.commands.run("close"); // the welcome screen says why
    const state = server.status === "connected" ? "connected" : "connecting";
    const text = `${server.name} is ${state}. Type /close to disconnect and close it.`;
    this.pushMessage(server.id, STATUS_BUFFER, makeMessage("system", text));
  }

  /**
   * /cycle: PART `channel` and JOIN it again at once, with its key, as one would with
   * /part and /join, but its buffer stays open with its Lines. Not in it (kicked): only
   * the JOIN. Returns the reason as sent, which may be cut.
   */
  private cycle(serverId: string, channel: string, reason: string): string {
    const session = this.liveSession(serverId);
    if (!session) return reason;
    const ctrl = this.getControl(serverId);
    const channelKey = this.key(serverId, channel);
    const key = session.keyOf(channel) ?? ctrl.joinKeys.get(channelKey)?.key;
    const sent = session.isIn(channel) ? session.part(channel, reason) : reason;
    ctrl.cycling.add(channelKey);
    if (key !== undefined) ctrl.joinKeys.set(channelKey, { name: channel, key });
    session.join([key === undefined ? { name: channel } : { name: channel, key }]);
    return sent;
  }

  /** Leaves `channel` for this run: sends PART if connected, and stops any rejoin. */
  private leave(serverId: string, channel: string, reason: string): void {
    this.markLeft(serverId, channel);
    const session = this.liveSession(serverId);
    // Not in it and no JOIN on the way (kicked, or a /msg #x buffer): nothing to PART.
    if (!session?.wantsIn(channel)) {
      this.conns.get(serverId)?.session.leave(channel);
      return;
    }
    const fitted = session.part(channel, reason);
    if (fitted !== reason) {
      this.pushMessage(serverId, STATUS_BUFFER, makeMessage("system", cutNote("part reason", fitted)));
    }
  }

  /** You left `channel`: a reconnect does not join it again, and a /join on the way no longer moves the view. */
  private markLeft(serverId: string, channel: string): void {
    const ctrl = this.getControl(serverId);
    const channelKey = this.key(serverId, channel);
    ctrl.left.set(channelKey, channel);
    this.requestedJoins.delete(joinKey(serverId, channelKey));
    ctrl.joinKeys.delete(channelKey);
  }

  /**
   * /join 0, confirmed: one JOIN 0 leaves every channel you are in. The server's PART for
   * each closes its buffer, and also marks it left, as /part does, so a later reconnect
   * does not join a channel of the config again. A server that ignores JOIN 0 sends no
   * PART, and then nothing changes.
   */
  private leaveAll(serverId: string): void {
    const session = this.liveSession(serverId);
    if (!session) return;
    this.getControl(serverId).leavingAll = true;
    session.send("JOIN", ["0"]);
  }

  /** The LogRecorder for `log`, with what it needs to know about each server. */
  private createLogRecorder(log: Log, backfillAfterMs: number | undefined): LogRecorder {
    return new LogRecorder(log, {
      bufferName: (serverId, name) => this.bufferKey(serverId, name),
      isStatus: (serverId, name) => this.same(serverId, name, STATUS_BUFFER),
      key: (serverId, name) => this.key(serverId, name),
      same: (serverId, a, b) => this.same(serverId, a, b),
      chantypes: (serverId) => this.chantypes(serverId),
      nick: (serverId) => this.servers.get(serverId)?.nick,
      isMentionIn: (serverId, target, text) => this.isMentionIn(serverId, target, text),
      shownLine: (serverId, bufferName, messageId) =>
        this.servers
          .get(serverId)
          ?.buffers[bufferName]?.messages.findLast((m) => m.id === messageId),
      newestServerTime: (serverId) => this.controls.get(serverId)?.newestServerTime,
      hasCap: (serverId, cap) => this.conns.get(serverId)?.session.caps.has(cap) === true,
      requestFill: (serverId, target, fill) => {
        const session = this.liveSession(serverId);
        if (!session) return;
        const pending = this.getControl(serverId).historyRequests;
        askFill(session, pending, target, this.key(serverId, target), fill);
      },
      notice: (serverId, text) =>
        this.pushMessage(serverId, STATUS_BUFFER, makeMessage("system", text)),
      requestBackfillTargets: (serverId, from, to) => {
        const session = this.liveSession(serverId);
        if (session) askBackfillTargets(session, this.getControl(serverId).historyRequests, from, to);
      },
      requestBackfill: (serverId, page) => {
        const session = this.liveSession(serverId);
        if (!session) return;
        askBackfill(session, this.getControl(serverId).historyRequests, this.key(serverId, page.target), page);
      },
    }, { backfillAfterMs });
  }

  /**
   * `batch` is the History batch `message` came in, if any. See replay.ts. A History
   * Line goes before the Line with id `beforeLineId`, if the Buffer still has it.
   * Returns true if the Buffer got the Line.
   */
  private pushMessage(
    serverId: string,
    targetName: string,
    message: ChatMessage,
    batch?: HistoryBatch,
    beforeLineId?: string,
  ): boolean {
    const server = this.servers.get(serverId);
    const bufferName = this.bufferKey(serverId, targetName);
    const buf = this.ensureBuffer(serverId, bufferName);
    if (!server || !buf) return false;
    // A DCC chat shows honk's own lines and the chat's, never a Chat line from the
    // server: a server could send one "from =bob" to fake the chat.
    if (buf.kind === "dcc" && !message.dcc && message.kind !== "system" && message.kind !== "error") return false;
    // PROTOTYPE e2e: the one gate for Lines shown. A protocol line never shows as text, and
    // a plain Chat line in a DM that must stay encrypted gets the warning: live, multiline,
    // History, the Log, yours or theirs.
    const mustEncrypt = buf.kind === "dm" && this.secure.required(serverId, buf.name);
    // Only SecureDms writes notes in such a DM: a server reply that would land here
    // (a fake "Read this code" line) goes to *status instead.
    if (mustEncrypt && !message.secureNote && (message.kind === "system" || message.kind === "error")) {
      return this.pushMessage(serverId, STATUS_BUFFER, message, batch, beforeLineId);
    }
    const chatLine = message.kind === "message" || message.kind === "action" || message.kind === "notice";
    if (chatLine && !message.encrypted) {
      if (isSecureLine(message.text)) return false;
      if (mustEncrypt) message = { ...message, unencrypted: true };
    }

    // Your login to NickServ shows as the Log keeps it: "IDENTIFY (hidden)" (#427).
    // Before the Replay check, so a History copy matches the hidden line it repeats.
    if (buf.kind === "dm" && message.from !== undefined) {
      const text = hideYourPasswords(buf.name, message.from, message.text, casemappingOf(server));
      if (text !== message.text) message = { ...message, text };
    }

    // A Replay of a line the buffer already has is dropped. See replay.ts.
    const verdict = checkReplay(buf.messages, message, batch);
    if (verdict.type === "replay") return false;
    if (verdict.type === "give-msgid") {
      const { msgid } = verdict;
      updateLines(server, bufferName, new Set([verdict.line.id]), (m) => ({ ...m, msgid }));
      this.emit();
      return false;
    }
    // Deleted before it came: it shows deleted, so it is never unread or a Mention.
    message = this.redactions.apply(serverId, message);

    // A history line that arrived while the connection was down counts as unread, and
    // as a mention if it is for you. See missed.ts. Not if your read marker is past it:
    // you read it on another client. See readMarker.ts.
    const ctrl = this.controls.get(serverId);
    const marker = this.readMarkerTracker.serverMarker(serverId, bufferName);
    const missed =
      isMissedLine(ctrl?.missed, bufferName, message) && !isMarkedRead(marker, message);
    if (missed && this.isForYou(serverId, buf.kind, message)) {
      message = { ...message, isMention: true };
    }

    const { messages, messageLimit: limit } = placeLine(buf, message, beforeLineId);

    const isActive =
      this.active?.serverId === serverId && this.active.buffer === bufferName;
    // A history line is unread if it is newer than your read marker, or if it came
    // while the connection was down. You see a line in the buffer on screen while you
    // are reading (see ReadMarkerTracker.isReading); it is read at once only if the
    // buffer has no badge. See markedRead.
    const afterMarker = isAfterMarker(marker, message);
    const seen = isActive && this.readMarkerTracker.isReading();
    const readAtOnce = seen && !hasBadge(buf);
    const unreadLine =
      !readAtOnce && isReadableLine(message) && (!message.isHistory || afterMarker || missed);
    // With countBotUnread: false, a bot's line is no unread line, but a Mention in it still marks the row.
    const countsAsUnread = unreadLine && this.countsInUnread(message);
    // History you have not read gets the divider even when you see it come in.
    // History can arrive out of order, so the divider goes on the oldest unread line.
    // The first unread line in a buffer with no badge starts the divider over: the
    // line it was on has been read.
    let movesDivider = countsAsUnread || (isActive && afterMarker && message.isHistory === true);
    if (movesDivider && buf.firstUnreadId && (hasBadge(buf) || !countsAsUnread)) {
      // The divider's line is usually near the end, so look from there.
      const first = messages.findLast((m) => m.id === buf.firstUnreadId);
      movesDivider = first !== undefined && message.timestamp < first.timestamp;
    }
    // A live Mention that is not a chat line (the kick of you) is no unread line, but
    // it still marks the row, unless you see it come in.
    const mentionEvent = message.isMention === true && !isReadableLine(message) && !message.isHistory && !seen;
    const hasMention =
      buf.hasMention ||
      mentionEvent ||
      (unreadLine &&
        (Boolean(message.isMention) ||
          (afterMarker && this.isForYou(serverId, buf.kind, message))));

    putBuffer(server, bufferName, {
      ...buf,
      messages,
      messageLimit: limit,
      unread: countsAsUnread ? buf.unread + 1 : buf.unread,
      hasMention,
      firstUnreadId: movesDivider ? message.id : buf.firstUnreadId,
    });
    this.emit();
    if (isActive) this.readMarkerTracker.onNewLine();

    if (!message.isMention) return true;
    const event: MentionEvent = {
      serverId,
      bufferName,
      bufferKind: buf.kind,
      kind: message.kind,
      from: message.from ?? "",
      // PROTOTYPE e2e: a notification never carries the text of an encrypted line.
      text: message.encrypted ? "(encrypted message)" : message.text,
      seen,
    };
    if (!message.isHistory && !message.isSelf) {
      for (const listener of this.mentionListeners) listener(event);
    } else if (missed) {
      this.queueMissedMention(serverId, event);
    }
    return true;
  }

  /**
   * The server says how far you have read `target`, at connect or because another
   * client of yours moved the marker. A buffer gets its badge and divider from the
   * lines after the marker, unless it is on screen with no badge. See readMarker.ts.
   */
  private onReadMarker(serverId: string, target: string, time: number): void {
    if (!this.readMarkerTracker.onServerMarker(serverId, target, time)) return;

    const server = this.servers.get(serverId);
    const bufferName = this.bufferKey(serverId, target);
    const buf = server?.buffers[bufferName];
    if (!server || !buf) return;
    const isActive = this.active?.serverId === serverId && this.active.buffer === bufferName;
    if (isActive && !hasBadge(buf)) return;
    const state = unreadAfter(
      buf.messages,
      time,
      (m) => this.isForYou(serverId, buf.kind, m),
      (m) => this.countsInUnread(m),
    );
    if (
      state.unread === buf.unread &&
      state.hasMention === buf.hasMention &&
      state.firstUnreadId === buf.firstUnreadId
    ) {
      return;
    }
    putBuffer(server, bufferName, { ...buf, ...state });
    this.emit();
  }

  /**
   * True if an unread line is for you: a mention, any DM line, or a line that names
   * you or one of your highlight words. Your nick is the one now, or the one you had
   * when the connection dropped ("goose" while you are back as "goose_"). A missed
   * History line that is for you is a Mention; see missed.ts.
   */
  private isForYou(serverId: string, kind: BufferKind, message: ChatMessage): boolean {
    if (message.isMention || isPersonal(kind)) return true;
    const nicks = [this.servers.get(serverId)?.nick, this.controls.get(serverId)?.missed?.nick];
    const mapping = this.casemapping(serverId);
    return (
      nicks.some((nick) => nick !== undefined && mentionsNick(message.text, nick, mapping)) ||
      mentionsHighlight(message.text, this.highlightsOf(serverId))
    );
  }

  /** Tells honk whether the terminal window has focus. See ReadMarkerTracker.isReading. */
  setFocused(focused: boolean): void {
    this.readMarkerTracker.setFocused(focused);
  }

  /** Tells honk you gave input. See ReadMarkerTracker.isReading for what counts. */
  noteInput(): void {
    this.readMarkerTracker.noteInput();
  }

  /**
   * The time to send as your read marker for a buffer: its newest line from someone
   * else. Undefined when honk can't send MARKREAD for it now. See ReadMarkerTracker.
   */
  private markReadTime(serverId: string, bufferName: string): number | undefined {
    const session = this.liveSession(serverId);
    const ctrl = this.getControl(serverId);
    const buf = this.servers.get(serverId)?.buffers[bufferName];
    if (!session || !ctrl.registered || !buf || !viaServer(buf.kind)) return undefined;
    if (!session.caps.has(READ_MARKER_CAP)) return undefined;
    return newestServerTime(buf.messages);
  }

  /**
   * Asks who sent you DMs while the connection was down, or since the Log's Sync marker
   * when honk was closed. Channel history comes with the join; DMs have no join. The
   * reply is handled in the TARGETS batch_end. Once per connection: /motd ends with the
   * same reply.
   */
  private askMissedDms(serverId: string, session: Session): void {
    const ctrl = this.getControl(serverId);
    const server = this.servers.get(serverId);
    if (!server || ctrl.targetsAsked || !session.caps.has("draft/chathistory")) return;
    ctrl.targetsAsked = true;
    const marker = this.logRecorder?.syncMarker(serverId);
    // The first connection of this run: what you missed is what the Log misses. No
    // channel counts as missed, the same as on any start.
    if (!ctrl.missed && marker !== undefined) {
      ctrl.missed = { since: marker, nick: server.nick, buffers: new Set() };
    }
    if (!ctrl.missed) return this.loadOpenDms(serverId, server, session);
    // From the earlier of the two, so a DM the Log misses is found too.
    const from = Math.min(ctrl.missed.since, marker ?? Infinity) - MISSED_MARGIN_MS;
    const limit = clampLimit(MISSED_TARGETS, session.chathistoryLimit);
    ctrl.missedTargets = { from, to: Date.now(), limit, pages: 1, lines: [] };
    requestTargets(session, from, ctrl.missedTargets.to, limit);
    this.logRecorder?.askedTargets(serverId);
  }

  /**
   * A page of the reply to TARGETS came. A full page may have left the newest targets
   * out, and those are most often the DMs you missed, so honk asks for the next page
   * (see nextTargetsFrom). The DMs of every page load once the last one came.
   */
  private missedTargetsCame(serverId: string, session: Session, lines: readonly Message[]): void {
    const paging = this.getControl(serverId).missedTargets;
    // Not a reply to askMissedDms, or one that came after its last page.
    if (!paging) return;
    paging.lines.push(...lines);
    const next = nextTargetsFrom(targetsOf(lines), paging);
    if (next === undefined) return this.loadMissedDms(serverId, session, paging.lines);
    paging.from = next;
    paging.pages++;
    requestTargets(session, next, paging.to, paging.limit);
    // The Sync marker waits SETTLE_MS for each page, not for all of them.
    this.logRecorder?.askedTargets(serverId);
  }

  /**
   * The reply to TARGETS came (`lines`, of every page), or a FAIL (the lines of the
   * pages before it). Loads each DM that wrote
   * to you since the missed window began: the missed-line checks in pushMessage then
   * badge and notify it. See missed.ts.
   */
  private loadMissedDms(serverId: string, session: Session, lines: readonly TargetsLine[]): void {
    const server = this.servers.get(serverId);
    const ctrl = this.controls.get(serverId);
    if (ctrl) ctrl.missedTargets = undefined;
    if (!server || !ctrl?.missed) return;
    const missed = ctrl.missed;
    const nicks = dmTargets(lines, [missed.nick, server.nick], this.casemapping(serverId), this.chantypes(serverId));
    // The list is a hint, not complete (ircv3-specifications#604), so the DMs open on
    // screen ask too.
    const named = new Set(nicks.map((n) => this.key(serverId, n)));
    for (const name of dmNames(server)) {
      if (!named.has(this.key(serverId, name))) nicks.push(name);
    }
    const buffers = new Set(missed.buffers);
    for (const nick of nicks) buffers.add(this.bufferKey(serverId, nick));
    ctrl.missed = { ...missed, buffers };
    askDmHistory(session, nicks, timestampParam(missed.since - MISSED_MARGIN_MS));
    this.logRecorder?.answeredTargets(serverId, nicks);
  }

  /**
   * With no missed window (the Log is off, or this is its first run), nothing was
   * missed, but a DM open from the last run (addServer) has no join to bring its read
   * marker and History. So ask for them as a join does.
   */
  private loadOpenDms(serverId: string, server: ServerState, session: Session): void {
    const nicks = dmNames(server);
    askDmHistory(session, nicks, "*");
    for (const nick of nicks) this.logRecorder?.askedLatest(serverId, nick);
  }

  /**
   * Remembers what honk knew when a registered connection is lost: the start of its
   * offline time, which the chat pane shows as a marker in each channel and DM (#248),
   * and what it may miss (see missed.ts).
   */
  private noteConnectionLost(serverId: string, ctrl: ServerControl): void {
    this.logRecorder?.connectionLost(serverId);
    const server = this.servers.get(serverId);
    if (!server || !ctrl.registered) return;
    startOffline(server);
    if (ctrl.lastHeardAt === undefined) return;
    ctrl.missed = {
      since: ctrl.lastHeardAt,
      nick: server.nick,
      buffers: new Set(server.bufferOrder),
    };
  }

  private queueMissedMention(serverId: string, event: MentionEvent): void {
    const ctrl = this.getControl(serverId);
    ctrl.missedMentions.push(event);
    if (ctrl.missedTimer) clearTimeout(ctrl.missedTimer);
    ctrl.missedTimer = setTimeout(() => {
      ctrl.missedTimer = null;
      const events = ctrl.missedMentions;
      ctrl.missedMentions = [];
      for (const listener of this.missedListeners) listener(events);
    }, MISSED_REPORT_DELAY_MS);
  }

  /**
   * You read `bufferName`: ReadMarkerTracker says so when it would send MARKREAD for it.
   * Its badge clears now, not when you switch to it, so a buffer you only flipped past
   * keeps its badge, the same as on your other clients. The badge is the one sign of
   * "not read yet":
   *
   * - The divider stays while you read, and goes when you leave or send a line, once
   *   the badge is gone (clearReadDivider). A buffer you flipped past keeps it.
   * - A line in the buffer on screen counts as unread while the badge is there
   *   (pushMessage), and a marker from another client can still lower it (onReadMarker).
   */
  private markedRead(serverId: string, bufferName: string): void {
    const server = this.servers.get(serverId);
    const buf = server?.buffers[bufferName];
    if (!server || !buf || !hasBadge(buf)) return;
    putBuffer(server, bufferName, { ...buf, unread: 0, hasMention: false });
    this.emit();
  }

  /**
   * Clears a buffer's divider when you leave it or send a line to it, unless it still
   * has a badge. See markedRead.
   */
  private clearReadDivider(serverId: string, bufferName: string): void {
    const server = this.servers.get(serverId);
    const buf = server?.buffers[bufferName];
    if (server && buf?.firstUnreadId && !hasBadge(buf)) {
      putBuffer(server, bufferName, { ...buf, firstUnreadId: undefined });
    }
  }

  setActive(serverId: string, name: string): void {
    const server = this.servers.get(serverId);
    if (!server) return;
    const bufferName = this.bufferKey(serverId, name);
    if (!server.buffers[bufferName]) return;

    const leaving =
      this.active?.serverId !== serverId || this.active.buffer !== bufferName
        ? this.active
        : null;
    this.active = { serverId, buffer: bufferName };
    this.activeChosen = true;
    if (leaving) this.reopen = null;
    // The tracker may count the buffer you leave as read first. See markedRead.
    this.readMarkerTracker.onActiveChanged(leaving);
    if (leaving) this.clearReadDivider(leaving.serverId, leaving.buffer);
    this.emit();
  }

  /**
   * Server id -> the nicks of its open DMs, in sidebar order, for the servers that have
   * any. honk saves this, and the next start passes it to addServer.
   */
  openDms(): Record<string, string[]> {
    const result: Record<string, string[]> = {};
    for (const id of this.serverOrder) {
      const server = this.servers.get(id);
      const nicks = server ? dmNames(server) : [];
      if (nicks.length > 0) result[id] = nicks;
    }
    // A server closed in this run comes back at the next start, with its DMs. One /close forgot does not.
    for (const [id, { dms, forgotten }] of this.closedServers) if (dms.length > 0 && !forgotten) result[id] = dms;
    return result;
  }

  /**
   * The buffer on screen when the last run quit (see state.ts), before the addServer of
   * the startup servers, which must include its server. When that server is added, an
   * open buffer (*status, a DM, a pin) shows at once. A channel of the config shows when
   * it joins: until then its server's *status does, and the server's other auto-joins
   * do not take the focus. Anything else is forgotten.
   *
   *   saved libera #rust, config joins #go and #rust -> libera *status, then #rust
   */
  restoreActive(saved: ActiveBuffer): void {
    this.reopen = { ...saved };
  }

  /** `channel` is the channel honk waits for to reopen. */
  private isReopen(serverId: string, channel: string): boolean {
    return this.reopen?.serverId === serverId && this.same(serverId, this.reopen.buffer, channel);
  }

  /**
   * The channel to reopen could not be joined: honk stops waiting and shows the first
   * channel it is in, as it would have without a saved buffer, and saves that.
   */
  private reopenFailed(serverId: string): void {
    this.reopen = null;
    // The *status on screen is saved, unless a channel replaces it.
    this.activeChosen = true;
    const server = this.servers.get(serverId);
    if (!server || this.active?.serverId !== serverId || this.active.buffer !== STATUS_BUFFER) return;
    const session = this.conns.get(serverId)?.session;
    const first = channelNames(server).find((name) => session?.isIn(name));
    if (first) this.setActive(serverId, first);
  }

  /**
   * addServer of the server of `reopen`: shows its buffer now, or its *status while it
   * waits for the channel to join. Not setActive: at startup no buffer is left.
   */
  private startReopen(serverId: string): void {
    const server = this.servers.get(serverId)!;
    const name = this.reopen!.buffer;
    if (this.hasBuffer(serverId, name)) {
      this.reopen = null;
      this.active = { serverId, buffer: this.bufferKey(serverId, name) };
      this.activeChosen = true;
    } else if (this.wantedChannels(serverId, server, false).some((c) => this.isReopen(serverId, c))) {
      this.active = { serverId, buffer: STATUS_BUFFER };
    } else {
      this.reopen = null;
    }
  }

  /**
   * The buffer to open at the next start, which honk saves: the one on screen, or the
   * channel still waiting to join while its server's *status shows. Null keeps the
   * saved one: before the focus first moves (the *status honk starts on is no choice),
   * and for a server honk does not save, such as the demo's.
   */
  activeToSave(): ActiveBuffer | null {
    const shown = this.reopen ?? (this.activeChosen ? this.active : null);
    if (!shown || !this.serverIds().includes(shown.serverId)) return null;
    return { ...shown };
  }

  /**
   * The pins saved by the last run (see state.ts), before addServer: each server opens
   * its pinned Buffers as it is added.
   */
  restorePins(saved: readonly Pin[]): void {
    this.pins = restoredPins(saved);
  }

  /**
   * The servers honk remembers (see ServerControl.added), in sidebar order, as state.json
   * keeps them, with the channels they should be in (see wantedChannels). No password:
   * see docs/adr/0006.
   */
  rememberedServers(): RememberedServer[] {
    const entry = (id: string, config: ServerConfig, name: string, channels: string[], stayOff: boolean) => {
      const { port, tls } = resolvePort(config);
      return {
        id,
        host: config.host,
        port,
        tls,
        nick: config.nick,
        channels,
        ...(name !== config.host ? { name } : {}),
        connect: !stayOff,
        // Without TLS nothing checks a pin (after /connect -notls): not saved.
        ...(config.tlsFingerprint && tls ? { tlsFingerprint: config.tlsFingerprint } : {}),
      };
    };
    const open = this.serverOrder.flatMap((id) => {
      const server = this.servers.get(id);
      const ctrl = this.controls.get(id);
      if (!server || ctrl?.added !== "remembered") return [];
      const config = { ...server.config, nick: this.savedNick(id, server) };
      return [entry(id, config, server.name, this.wantedChannels(id, server, true), this.savedStayOff(id))];
    });
    // Closed for this run with Alt+W or a click: it comes back at the next start.
    const closed = [...this.closedServers].flatMap(([id, c]) =>
      c.added === "remembered" && !c.forgotten ? [entry(id, c.config, c.config.name ?? c.config.host, c.config.channels ?? [], c.stayOff)] : [],
    );
    return [...open, ...closed];
  }

  /**
   * A /register made `account` and logged us in to it. Until honk quits, each reconnect
   * logs in to it with SASL PLAIN. honk writes the password to the config file only when
   * you type /save (docs/adr/0006), so it says so:
   *
   *   Until honk quits, it logs in as goose each time it reconnects to lab.
   *   Type /save to log in at every start.
   *
   * For a server in the config already, /save updates its entry (see saveServer).
   */
  private useLogin(serverId: string, account: string, password: string): void {
    const server = this.servers.get(serverId);
    if (!server) return;
    server.config = { ...server.config, username: account, password, authMethod: "sasl" };
    this.loginByCommand.add(serverId);
    const conn = this.conns.get(serverId);
    if (conn) {
      conn.config = server.config;
      conn.session.useLogin(account, password);
    }
    this.showReply(serverId, [
      `Until honk quits, it logs in as ${account} each time it reconnects to ${server.name}.`,
      "Type /save to log in at every start.",
    ]);
  }

  /**
   * /save: copies the server into the config file's "servers" (see configServers.ts),
   * with the channels it should be in and the login honk uses on it: the one from
   * --password, or from /register and /verify. From then on the config owns it, so honk
   * no longer remembers it in state.json. A server the file has already gets only the
   * login and pin a command set in this run (see loginKeys). Returns the one line to show, which never
   * holds the password:
   *
   *   Saved HonkLab to /home/goose/.config/honk/config.json.
   *   Updated HonkLab in /home/goose/.config/honk/config.json.
   *   HonkLab in /home/goose/.config/honk/config.json is already up to date.
   */
  saveServer(serverId: string): { text: string; kind: MessageKind }[] {
    const server = this.servers.get(serverId);
    if (!server) return [{ text: "There is no server to save here.", kind: "error" }];
    if (this.demo.has(serverId)) return [{ text: "The demo's servers can't be saved.", kind: "error" }];
    const { config } = server;
    const path = this.configPath;
    if (!path) return [{ text: "honk has no config file to save to.", kind: "error" }];
    const { port, tls } = resolvePort(config);
    const channels = this.wantedChannels(serverId, server, true);
    const entry = savedServer({
      id: serverId,
      name: server.name,
      host: config.host,
      port,
      tls,
      nick: config.nick,
      username: config.username,
      password: config.password,
      authMethod: config.authMethod,
      channels,
      tlsFingerprint: config.tlsFingerprint,
      tlsServerName: config.tlsServerName,
      ignore: config.ignore,
    });
    let outcome: SaveOutcome;
    try {
      const changed = { login: this.loginByCommand.has(serverId), pin: this.pinnedByCommand.has(serverId) };
      outcome = saveServerToConfig(path, entry, changed);
    } catch (err) {
      return [{ text: `Could not save ${server.name} to ${path}: ${(err as Error).message}`, kind: "error" }];
    }
    const { result, passwordLeftOut } = outcome;
    if (result === "same-id") {
      return [{ text: `A server with the id ${serverId} is already in ${path}. Edit that one there.`, kind: "error" }];
    }
    if (result === "several") {
      return [{ text: `Several servers in ${path} have the host ${config.host} and its port, and none has the id ${serverId}. Edit the right one there.`, kind: "error" }];
    }
    // A /register on a server whose entry has passwordCommand: honk keeps that login
    // until it quits, also across a /reload (see keepFromCommands), but can't save it.
    const note = passwordLeftOut
      ? [{ text: `honk did not save the password: ${server.name} reads it with passwordCommand. Store the new password where that command reads it.`, kind: "system" as const }]
      : [];
    // Else the file holds the login from the command now.
    if (!passwordLeftOut) this.loginByCommand.delete(serverId);
    if (result === "up-to-date") return note.length ? note : [{ text: `${server.name} in ${path} is already up to date.`, kind: "system" }];
    // The config file owns the server now, and holds its pin: a command no longer
    // changes it. A remembered server it updated is no longer kept in state.json.
    this.ownedByFile(serverId);
    this.pinnedByCommand.delete(serverId);
    this.emit();
    return [{ text: result === "updated" ? `Updated ${server.name} in ${path}.` : `Saved ${server.name} to ${path}.`, kind: "system" }, ...note];
  }

  /**
   * /reload: reads the config file's servers again, and makes honk match them, by id:
   *
   *   a new entry           -> the server opens, and connects unless "autoConnect": false
   *   an entry gone         -> its server closes, as Alt+W closes it
   *   host, port, login...  -> a connected server connects again (see needsReconnect)
   *   name, channels...     -> taken as they are; a new channel is joined
   *
   * Servers added with /connect, and ones closed in this run, stay as they are, unless the
   * file now has their id: then the file owns them, as after /save. A login from /register
   * and a pin from /trust are kept over the file's until /save writes them. A file honk
   * can't read changes nothing. The settings whose scope is "core" apply here, and `client`
   * says what the Client's part did (see ClientReload). Returns the lines to show:
   *
   *   Reloaded /home/goose/.config/honk/config.json: opened lab, reconnected OverTheWire.
   */
  reloadConfig(client: ClientReload): ReloadResult {
    const path = this.configPath;
    if (!path) return { ok: false, lines: [{ text: "honk has no config file to reload.", kind: "error" }] };
    let reloaded: LoadedConfig;
    try {
      reloaded = readReloadable(path, this.startArgs);
    } catch (err) {
      if (!isFileProblem(err)) throw err;
      return { ok: false, lines: [{ text: nothingChanged(err), kind: "error" }] };
    }
    const entries = reloaded.servers;
    const wanted = new Set(entries.map((e) => e.id));
    // First, so a server that connects below already goes through the new top-level proxy.
    const core = this.applyCoreSettings(settingsOf(reloaded));
    // The names of the servers, by what /reload did to them, in the order it says them.
    const done: Record<"opened" | "closed" | "reconnected" | "updated", string[]> = { opened: [], closed: [], reconnected: [], updated: [] };

    for (const id of [...this.serverOrder]) {
      const server = this.servers.get(id);
      if (!server || this.demo.has(id) || wanted.has(id)) continue;
      // Only the config's own servers: one you added is not in the file.
      if (this.getControl(id).added !== undefined) continue;
      if (this.closeServer(id)) done.closed.push(server.name);
    }

    for (const entry of entries) {
      const server = this.servers.get(entry.id);
      if (!server) {
        if (this.closedServers.has(entry.id)) continue;
        this.addServer(entry);
        done.opened.push(this.servers.get(entry.id)?.name ?? entry.id);
        continue;
      }
      const ctrl = this.getControl(entry.id);
      const adopted = ctrl.added !== undefined;
      // The file has its id now: it owns the server, as after /save. Its pin wins over
      // the one the server came with (state.json, /connect -fingerprint).
      if (adopted && entry.tlsFingerprint) this.pinnedByCommand.delete(entry.id);
      const config = this.keepFromCommands(entry.id, server.config, entry);
      if (!adopted && Bun.deepEquals(config, server.config)) continue;
      this.ownedByFile(entry.id);
      const trying = this.isTrying(entry.id);
      const reconnect = trying && (needsReconnect(server.config, config) || this.proxyMoved(entry.id, config));
      setConfig(server, config);
      const conn = this.conns.get(entry.id);
      if (conn && config.regainNick === false) this.stopRegain(entry.id, conn);
      // A connected server keeps the nick the network knows, such as goose_, until a new login.
      if (!trying) server.nick = config.nick;
      this.logRecorder?.setNetwork(entry.id, { display: config.name || config.host, exclude: config.logExclude ?? [] });
      if (reconnect) {
        void this.connectServer(entry.id);
        done.reconnected.push(server.name);
        continue;
      }
      done.updated.push(server.name);
      // A channel new in the file is joined now, not at the next login.
      if (conn?.joined && this.liveSession(entry.id)) this.autojoin(entry.id, conn, []);
    }
    // A new top-level proxy moves each server that uses it, also one the file does not
    // have (added with /connect).
    if (core.includes("proxy")) done.reconnected.push(...this.followProxy());
    const applied = SETTING_KEYS.filter((key) => core.includes(key) || client.applied.includes(key));
    const { later, notes } = client;

    const quoted = (keys: SettingKey[]) => andList(keys.map((key) => `"${key}"`));
    const parts = Object.entries(done)
      .filter(([, names]) => names.length > 0)
      .map(([verb, names]) => `${verb} ${names.join(", ")}`);
    if (applied.length > 0) parts.push(`changed ${quoted(applied)}`);
    parts.push(...notes);
    const lines: { text: string; kind: MessageKind }[] = [];
    if (parts.length > 0) lines.push({ text: `Reloaded ${path}: ${parts.join(", ")}.`, kind: "system" });
    if (later.length > 0) {
      lines.push({ text: `${quoted(later)} ${later.length === 1 ? "changes" : "change"} when honk starts again.`, kind: "system" });
    }
    if (lines.length === 0) lines.push({ text: `Nothing changed in ${path}.`, kind: "system" });
    this.emit();
    return { ok: true, lines };
  }

  /**
   * The settings screen saves a setting whose scope is "core" here: the Core writes
   * `value` for `key` in the config file (undefined takes the key out, back to its
   * default), then applies the file's settings. Only the settings are read, so a server
   * entry honk can't use does not stop a save. Returns why it could not, and then the
   * file is unchanged:
   *
   *   saveCoreSetting("ctcpTime", "utc")   -> undefined, and CTCP TIME answers in UTC
   *   saveCoreSetting("joinPart", "smart") -> '"joinPart" is the Client's to save'
   */
  saveCoreSetting<K extends SettingKey>(key: K, value: SettingValues[K] | undefined): string | undefined {
    if (SETTINGS[key].scope !== "core") return `"${key}" is the Client's to save`;
    const path = this.configPath;
    if (!path) return "honk has no config file to save to.";
    try {
      saveSettingInFile(path, key, value);
      const applied = this.applyCoreSettings({ ...readSettingsFile(path), ...flagValues(this.startArgs) });
      if (applied.includes("proxy")) this.followProxy();
      this.emit();
    } catch (err) {
      if (!isFileProblem(err)) throw err;
      return (err as Error).message;
    }
    return undefined;
  }

  /** The settings whose scope is "core", as the Core uses them now, for the settings screen. */
  coreSettings(): Partial<SettingValues> {
    return Object.fromEntries(SETTING_KEYS.filter((key) => SETTINGS[key].scope === "core").map((key) => [key, this.settings[key]]));
  }

  /**
   * Applies the settings in `values` whose scope is "core" and that changed, such as
   * "highlights" or "proxy", and returns their keys. A server keeps its connection: with
   * a new "proxy", the caller runs followProxy.
   *
   *   applyCoreSettings({ ...settings, ctcpTime: "local" }) -> ["ctcpTime"]
   */
  private applyCoreSettings(values: SettingValues): SettingKey[] {
    const applied = changedSettings(this.settings, values).filter((key) => SETTINGS[key].scope === "core");
    const inEffect = settingsInEffect(values);
    // While it is still on: the channels you type in must not see you typing on.
    if (applied.includes("sendTyping") && !inEffect.sendTyping) this.typing.stopSending();
    this.settings = { ...values };
    this.inEffect = inEffect;
    return applied;
  }

  /**
   * Connects again each server whose Session goes through another proxy than its config
   * and the top-level "proxy" now say. Returns their names.
   */
  private followProxy(): string[] {
    const moved: string[] = [];
    for (const id of this.serverOrder) {
      const server = this.servers.get(id);
      if (!server || !this.isTrying(id) || !this.proxyMoved(id, server.config)) continue;
      void this.connectServer(id);
      moved.push(server.name);
    }
    return moved;
  }

  /**
   * How an image preview from a Buffer of `serverId` loads (#512): through the proxy its
   * IRC link uses, or not at all for an onion or a server set to "off" (#545). Without a
   * Server, the top-level proxy.
   */
  previewRoute(serverId: string | undefined): PreviewRoute {
    const config = serverId === undefined ? undefined : this.servers.get(serverId)?.config;
    return previewRoute(config?.host, config?.proxy ?? this.inEffect.proxy, config && serverId, config?.images?.preview);
  }

  /** True if the server's Session goes through another proxy than `config` and the top-level "proxy" now name. */
  private proxyMoved(serverId: string, config: ServerConfig): boolean {
    const conn = this.conns.get(serverId);
    return conn !== undefined && conn.proxy !== (config.proxy ?? this.inEffect.proxy);
  }

  /** The config file owns this server now, after /save or /reload: honk no longer remembers it in state.json. */
  private ownedByFile(serverId: string): void {
    const ctrl = this.getControl(serverId);
    ctrl.added = undefined;
    ctrl.linkOnly = undefined;
  }

  /**
   * A server's new config from the file, with what a command set in this run and /save has
   * not written yet: the login of /register or /verify, and the pin of /trust.
   */
  private keepFromCommands(serverId: string, current: ServerConfig, next: ServerConfig): ServerConfig {
    let config = next;
    if (this.loginByCommand.has(serverId)) {
      const { username, password, authMethod } = current;
      config = { ...config, username, password, authMethod };
    }
    if (this.pinnedByCommand.has(serverId)) config = { ...config, tlsFingerprint: current.tlsFingerprint };
    return config;
  }

  /**
   * /ignore and /unignore (#361): the server's ignore list is now `list`. It is saved in
   * the server's entry in the config file, when the file has one; else it holds until
   * honk quits, and /save takes it to the config. Returns the lines to show:
   *
   *   lab in the config     -> "Saved in /home/goose/.config/honk/config.json."
   *   lab added by /connect -> "Until honk quits: lab is not in ....\nTo add it there, with this list, type:\n  /save"
   */
  setIgnoreList(serverId: string, list: string[]): { text: string; kind: MessageKind }[] {
    const server = this.servers.get(serverId);
    if (!server) return [];
    // In place: a new config object would make the next connect build a new Session
    // (see connectServer), and the Session does not read this list.
    server.config.ignore = list;
    if (this.demo.has(serverId)) return [{ text: "Until honk quits: the demo's servers are not saved.", kind: "system" }];
    const path = this.configPath;
    if (!path) return [{ text: "Until honk quits: honk has no config file to save it in.", kind: "system" }];
    try {
      if (saveIgnoreToConfig(path, serverId, list)) return [{ text: `Saved in ${path}.`, kind: "system" }];
    } catch (err) {
      return [{ text: `Could not save it in ${path}: ${(err as Error).message}. It holds until honk quits.`, kind: "error" }];
    }
    const text = `Until honk quits: ${server.name} is not in ${path}.\nTo add it there, with this list, type:` + command("/save");
    return [{ text, kind: "system" }];
  }

  /**
   * The ids of every server whose DMs, pins and renames honk saves: also those closed in
   * this run, but not the demo's. One /close forgot has none, so its saved ones go away.
   */
  serverIds(): string[] {
    return [...this.serverOrder, ...this.closedServers.keys()].filter((id) => !this.demo.has(id));
  }

  /** The ids of the servers /close forgot in this run (see closeServer). */
  private forgotten(): Set<string> {
    return new Set([...this.closedServers].filter(([, c]) => c.forgotten).map(([id]) => id));
  }

  /** All Pinned buffers in their order, also those of a server closed in this run. honk saves them. */
  pinnedBuffers(): Pin[] {
    const forgotten = this.forgotten();
    return this.pins.filter((p) => !forgotten.has(p.serverId)).map((p) => ({ ...p }));
  }

  /** Server id -> its renamed channels, for the servers that have any. honk saves them. */
  renamedChannels(): Record<string, ChannelRenames> {
    const result: Record<string, ChannelRenames> = {};
    const forgotten = this.forgotten();
    for (const [id, renames] of this.channelRenames) {
      if (Object.keys(renames).length > 0 && !forgotten.has(id)) result[id] = { ...renames };
    }
    return result;
  }

  /** True if Buffer `name` of this server is pinned. */
  isPinned(serverId: string, name: string): boolean {
    return isPinned(this.pins, serverId, this.bufferKey(serverId, name));
  }

  /**
   * Pins a channel or DM: it moves to the end of the Pinned section. Returns false for
   * *status, a Buffer that is not open, or one pinned already.
   */
  pin(serverId: string, name: string): boolean {
    const key = this.bufferKey(serverId, name);
    const buf = this.servers.get(serverId)?.buffers[key];
    if (!buf || !canPin(buf) || isPinned(this.pins, serverId, key)) return false;
    this.pins = withPin(this.pins, { serverId, buffer: key });
    this.emit();
    return true;
  }

  /** Unpins a Buffer: it goes back to its server's group. Returns false if it was not pinned. */
  unpin(serverId: string, name: string): boolean {
    if (!this.isPinned(serverId, name)) return false;
    this.pins = withoutPin(this.pins, serverId, this.bufferKey(serverId, name));
    this.emit();
    return true;
  }

  /**
   * Moves a pin one place up (-1) or down (1) in the Pinned section. A hidden pin of a
   * server closed in this run keeps its place.
   */
  movePin(serverId: string, name: string, delta: 1 | -1): void {
    const key = this.bufferKey(serverId, name);
    this.pins = movedPin(this.pins, serverId, key, delta, (p) => this.isShown(p));
    this.emit();
  }

  openDm(serverId: string, nick: string): void {
    this.ensureBuffer(serverId, nick, "dm");
    this.setActive(serverId, nick);
  }

  /**
   * A click on a channel name in the chat: switches to the channel when it has
   * a buffer on this server, and joins it otherwise. A typed "/join" sends JOIN
   * even then, to get back into a channel whose rejoin failed; a click should
   * not send one JOIN per click. A buffer you were kicked from joins too: a click on
   * "#secret" in an invite after a kick must get you back in. A buffer that waits for
   * Enter (from a link) only switches: Enter there joins with its key.
   */
  openChannel(serverId: string, channel: string): void {
    const key = this.bufferKey(serverId, channel);
    const buf = this.servers.get(serverId)?.buffers[key];
    if (buf?.kind === "channel" && !buf.kicked) {
      this.setActive(serverId, key);
      return;
    }
    const on = this.active?.serverId === serverId ? this.active : undefined;
    this.commands.run(`join ${channel}`, on);
  }

  /** True if the sidebar shows this pin: its server is open now. */
  private isShown(pin: Pin): boolean {
    return this.servers.get(pin.serverId)?.buffers[pin.buffer] !== undefined;
  }

  /** The pins the sidebar shows. */
  private shownPins(): Pin[] {
    return this.pins.filter((p) => this.isShown(p));
  }

  /** The sidebar shows only the Pinned and unread Buffers (Alt+H): see setSidebarHideRead. */
  private sidebarHideRead = false;

  /**
   * Alt+H turned "Show Only Pinned and Unread" on or off. The manager walks (Alt+Up,
   * Alt+Down) and closes Buffers in sidebar order, so it needs to know which ones the
   * sidebar shows. The App owns and saves the choice: it is a Client's display setting
   * (docs/adr/0008), as the active Buffer is, which the manager also holds for now.
   */
  setSidebarHideRead(on: boolean): void {
    this.sidebarHideRead = on;
  }

  /** Whether "Show Only Pinned and Unread" is on, as last set. */
  isHidingRead(): boolean {
    return this.sidebarHideRead;
  }

  /** Every Buffer the sidebar shows, in its order. See sidebarRows. */
  private screenOrder(): ActiveBuffer[] {
    const servers = this.serverOrder.flatMap((id) => this.servers.get(id) ?? []);
    return sidebarOrder(sidebarRows(servers, this.pins, this.active, this.sidebarHideRead));
  }

  /** Alt+1 to Alt+9: the `n`th Buffer of the Pinned section, from 1. Nothing if there are fewer. */
  selectPin(n: number): void {
    const pin = this.shownPins()[n - 1];
    if (pin) this.setActive(pin.serverId, pin.buffer);
  }

  /** Alt+Up and Alt+Down: the Buffer above or below in the sidebar, around the ends. */
  cycleBuffer(delta: 1 | -1): void {
    const flat = this.screenOrder();
    if (flat.length === 0) return;
    const idx = this.active
      ? flat.findIndex(
          (x) =>
            x.serverId === this.active!.serverId &&
            x.buffer === this.active!.buffer,
        )
      : 0;
    const nextIdx = (idx + delta + flat.length) % flat.length;
    const next = flat[nextIdx]!;
    this.setActive(next.serverId, next.buffer);
  }

  // ---- The offline demo (honk --demo, /demo). See demoMode.ts. ----

  /** The demo: it answers for its servers, which have no connection. */
  private demo = new Demo({
    server: (serverId) => this.servers.get(serverId),
    show: (serverId, buffer, message) => void this.pushMessage(serverId, buffer, message),
    openBuffer: (serverId, name, kind) => this.ensureBuffer(serverId, name, kind),
    closeBuffer: (serverId, name) => this.close(serverId, name),
    focus: (serverId, name) => this.setActive(serverId, name),
    clearReadDivider: (serverId, name) => this.clearReadDivider(serverId, name),
  });

  /** The slash commands. See slashCommands.ts. */
  private commands = new Commands({
    active: () => this.active ?? undefined,
    cleared: (serverId, name) => {
      // Not reloaded when the connection is ready. See reloadEarlyBuffers.
      const ctrl = this.getControl(serverId);
      ctrl.earlyBuffers = ctrl.earlyBuffers.filter((early) => !this.same(serverId, early, name));
      // A /history after /clear starts over from the latest Lines.
      ctrl.historyEdges.delete(this.key(serverId, name));
    },
    server: (serverId) => this.servers.get(serverId),
    servers: () => this.serverOrder.flatMap((id) => this.servers.get(id) ?? []),
    session: (serverId) => this.liveSession(serverId),
    isTrying: (serverId) => this.isTrying(serverId),
    show: (serverId, buffer, message) => void this.pushMessage(serverId, buffer, message),
    showFrom: (serverId, kind, text) => this.showInActiveFrom(serverId, kind, text),
    showNotice: (kind, text) => this.addAppNotice(text, kind),
    welcomeNick: () => this.welcomeNick(),
    clearNotices: () => this.clearNotices(),
    // A buffer you ask for (/msg #rust) opens, even for a channel you are not in.
    openBuffer: (serverId, name) => void this.ensureBuffer(serverId, name, undefined, true),
    close: (serverId, name, reason) => this.close(serverId, name, reason),
    // A typed /close: it also forgets a remembered server.
    closeServer: (serverId) => this.closeServer(serverId, true),
    saveServer: (serverId) => this.saveServer(serverId),
    checkForUpdate: () => this.checkForUpdate(),
    setIgnoreList: (serverId, list) => this.setIgnoreList(serverId, list),
    pin: (serverId, name) => this.pin(serverId, name),
    unpin: (serverId, name) => this.unpin(serverId, name),
    joinKey: (serverId, channel) => this.getControl(serverId).joinKeys.get(this.key(serverId, channel))?.key,
    useKeys: (serverId, keys) => this.useKeys(serverId, keys),
    reopenServer: (target) => this.reopenServer(target),
    trust: (serverId, fingerprint) => this.trust(serverId, fingerprint),
    focus: (serverId, name) => this.setActive(serverId, name),
    joining: (serverId, channel) => this.noteRequestedJoin(serverId, channel),
    asking: (serverId, kind, name) => void this.getControl(serverId).asked.ask(kind, this.key(serverId, name)),
    hostOf: (serverId, nick) => this.conns.get(serverId)?.users.hostOf(nick),
    registering: (serverId, password) => this.accountRegistrations.asked(serverId, password),
    askingCtcp: (serverId, nick, command, text) =>
      this.ctcpQueries.ask(serverId, this.key(serverId, nick), command, text),
    cycle: (serverId, channel, reason) => this.cycle(serverId, channel, reason),
    dcc: (serverId, words, text) => this.dcc.command(serverId, words, text),
    dccSay: (serverId, buffer, text, action) => this.dccSay(serverId, buffer, text, action),
    leaveAll: (serverId) => this.leaveAll(serverId),
    askingMotd: (serverId) => void (this.getControl(serverId).motdAsked = true),
    askingAway: (serverId, text) => void (this.getControl(serverId).awayAsked = text),
    typedNick: (serverId) => {
      const conn = this.conns.get(serverId);
      if (conn) this.stopRegain(serverId, conn);
    },
    split: (session, target, kind, text) => splitForSend(session, target, kind, text),
    send: (serverId, session, target, kind, text, parts) => this.send(serverId, session, target, kind, text, parts),
    pending: (serverId) => this.getControl(serverId).historyRequests,
    historyEdge: (serverId, key) => this.getControl(serverId).historyEdges.get(key),
    // A typed /connect (or /trust) makes a link's server yours again: what it does now is saved.
    connect: (serverId) => {
      this.getControl(serverId).linkOnly = undefined;
      void this.connectServer(serverId);
    },
    addServer: (config) => this.addServer(config, [], {}, "new"),
    // Only /disconnect: quitting honk leaves each server as it was, for the next start.
    disconnect: (serverId, reason) => {
      const ctrl = this.getControl(serverId);
      ctrl.stayOff = true;
      ctrl.linkOnly = undefined;
      this.disconnectServer(serverId, reason);
    },
    disconnectAll: () => this.disconnectAll(),
    startDemo: () => this.startDemo(),
    demoCommand: (cmd, args, rest, server, activeBuffer, reply) =>
      this.demo.has(server.id) && this.demo.command(cmd, args, rest, server, activeBuffer, reply),
    emit: () => this.emit(),
  });

  /** Adds the demo networks, opens #honk, and starts the timeline of incoming messages. */
  startDemo(): void {
    // A second /demo brings back the demo servers you closed, fresh. The timeline goes on.
    const servers = demoServers(Date.now());
    for (const server of servers) {
      if (this.servers.has(server.id)) continue;
      this.servers.set(server.id, server);
      this.controls.set(server.id, createControl());
      this.serverOrder.push(server.id);
    }
    this.takeNotices();
    this.setActive(DEMO_START.serverId, DEMO_START.buffer);
    if (!this.demo.started) this.demo.start(servers.map((server) => server.id));
  }

  /** Forgets a server and what honk keeps for it. Its connection must be closed first. */
  private removeServer(serverId: string): void {
    if (this.reopen?.serverId === serverId) this.reopen = null;
    const ctrl = this.controls.get(serverId);
    if (ctrl?.missedTimer) clearTimeout(ctrl.missedTimer);
    if (ctrl) stopOnConnect(ctrl);
    this.servers.delete(serverId);
    this.controls.delete(serverId);
    this.readMarkerTracker.forget(serverId);
    this.serverOrder = this.serverOrder.filter((id) => id !== serverId);
  }

  /**
   * Opens the Buffer of a DCC chat with `nick`, "=bob" as irssi names it (a nick can't
   * start with "="), and puts it on screen. Its key.
   */
  private openDccChat(serverId: string, nick: string): string {
    const key = this.bufferKey(serverId, `=${nick}`);
    this.ensureBuffer(serverId, key, "dcc", true);
    this.setActive(serverId, key);
    return key;
  }

  /**
   * Sends `text` (an action with `action`) in a DCC chat Buffer, and shows it. Undefined
   * when `buffer` is not a DCC chat; false, with an error shown, when the chat ended.
   */
  private dccSay(serverId: string, buffer: string, text: string, action: boolean): boolean | undefined {
    const key = this.bufferKey(serverId, buffer);
    if (this.servers.get(serverId)?.buffers[key]?.kind !== "dcc") return undefined;
    const chat = this.dcc.chatIn(serverId, key);
    if (!chat?.say(text, action)) {
      this.pushMessage(serverId, key, makeMessage("error", "This DCC chat has ended. Accept a new offer to chat again."));
      return false;
    }
    const nick = this.servers.get(serverId)?.nick;
    this.pushMessage(serverId, key, makeMessage(action ? "action" : "message", text, { from: nick, isSelf: true, dcc: true }));
    return true;
  }

  /**
   * Runs a line typed in the input: a slash command, or text for the active buffer.
   * "refused": honk sent nothing and said why at once, so the input keeps the line (#420).
   * Text in *status counts too: its note says to join a channel first.
   *
   * `typedIn`: the buffer the input showed. When the active buffer is another one, a switch
   * the screen has not drawn yet, honk runs nothing: the line was written for `typedIn`.
   */
  handleInput(raw: string, typedIn?: ActiveBuffer | null): "quit" | "refused" | void {
    if (typedIn !== undefined && (typedIn?.serverId !== this.active?.serverId || typedIn?.buffer !== this.active?.buffer)) {
      return "refused";
    }
    const trimmed = raw.trim();
    if (!trimmed) return this.joinOnEnter();

    // PROTOTYPE e2e: /secure and /trust in a DM.
    if (this.active && this.isSecureLine(this.active.serverId, this.active.buffer, trimmed)) return this.secureCommand(this.active.serverId, this.active.buffer, trimmed);
    if (trimmed.startsWith("/")) {
      return this.commands.run(trimmed.slice(1));
    }
    if (!this.sendText(raw)) return "refused";
  }



  /**
   * Sends pasted lines to the active buffer. With draft/multiline they go out in as few
   * batches as the server's max-lines and max-bytes allow, at most
   * MAX_MULTILINE_PASTE_LINES lines (#178). Without it, one message each, at most
   * MAX_PASTE_LINES. A line that starts with "/" is sent as
   * text, not run as a command.
   */
  sendLines(lines: string[]): void {
    if (!this.active) return;
    const { serverId, buffer } = this.active;
    // With draft/multiline, batches; sendText cuts them and checks the line count.
    if (lines.length > 1 && this.multilineTo(serverId, buffer)) {
      this.sendText(lines.join("\n"));
      return;
    }
    if (lines.length > MAX_PASTE_LINES) {
      this.pushMessage(
        serverId,
        buffer,
        makeMessage("error", pasteTooLong(lines.length, MAX_PASTE_LINES)),
      );
      return;
    }
    for (const line of lines) {
      if (!this.sendText(line)) return;
    }
  }

  /**
   * How many messages sendLines(lines) sends to the active buffer: batches with
   * draft/multiline, one or more per line without it. Undefined when sendLines would
   * send nothing and say why (too many lines, not connected). Sends nothing itself.
   */
  pasteMessages(lines: string[]): number | undefined {
    if (!this.active) return undefined;
    const { serverId, buffer } = this.active;
    const plain = lines.length > MAX_PASTE_LINES ? undefined : lines.length;
    // A DCC chat and the demo take one message per line, with no server.
    if (this.demo.has(serverId) || this.servers.get(serverId)?.buffers[this.bufferKey(serverId, buffer)]?.kind === "dcc") {
      return plain;
    }
    const session = this.liveSession(serverId);
    if (!session || this.whyNotSend(serverId, buffer) || this.whyNotTalk(serverId, buffer)) return undefined;
    const limits = session.multiline;
    if (limits && lines.length > 1) {
      // Cutting only adds lines: a paste over the limit is refused before it is cut.
      if (lines.length > MAX_MULTILINE_PASTE_LINES) return undefined;
      const batches = this.batchesFor(session, buffer, lines.join("\n"), limits);
      return typeof batches === "string" ? undefined : batches.length;
    }
    if (plain === undefined) return undefined;
    let n = 0;
    for (const line of lines) {
      const { parts } = messageParts(session, buffer, line);
      if (typeof parts === "string") return undefined;
      n += parts.length;
    }
    return n;
  }

  /**
   * The draft/multiline limits for a message to `buffer`, or undefined when it can't
   * go as a batch: no cap or no connection, a DCC chat, or the demo.
   */
  private multilineTo(serverId: string, buffer: string): MultilineLimits | undefined {
    if (this.demo.has(serverId) || this.servers.get(serverId)?.buffers[this.bufferKey(serverId, buffer)]?.kind === "dcc") {
      return undefined;
    }
    return this.liveSession(serverId)?.multiline;
  }

  /**
   * Sends a message to the active buffer. False (with an error shown) if it can't.
   * Text with "\n" (a paste, see sendLines) goes as draft/multiline batches; so does a
   * long line, as parts joined with draft/multiline-concat, when the server allows it.
   */
  private sendText(raw: string): boolean {
    if (!raw.trim() || !this.active) return false;
    this.commands.textSent();
    const { serverId, buffer } = this.active;
    const server = this.servers.get(serverId);
    // A DCC chat goes straight to the peer, with or without the server.
    const said = this.dccSay(serverId, buffer, raw, false);
    if (said !== undefined) return said;
    if (server && this.demo.has(serverId) && buffer !== STATUS_BUFFER) {
      this.demo.say(serverId, buffer, raw);
      return true;
    }
    const session = this.liveSession(serverId);
    const why = this.whyNotSend(serverId, buffer);
    if (why || !session) {
      if (why) this.pushMessage(serverId, buffer, makeMessage(why.kind, why.text));
      return false;
    }

    this.clearReadDivider(serverId, buffer);
    // PROTOTYPE e2e: an encrypted DM takes every line, or sends none. Never plain text.
    if (this.secure.required(serverId, buffer)) {
      const sent = this.secure.send(serverId, buffer, "message", raw);
      if (sent) this.typing.sentMessage(serverId, buffer);
      return sent;
    }
    // A DCC chat and the demo returned above. Without the cap, splitForSend refuses a "\n".
    const limits = session.multiline;
    if (raw.includes("\n") && limits) return this.sendBatches(serverId, session, buffer, raw, limits);
    const { text, parts } = messageParts(session, buffer, raw);
    if (typeof parts === "string") {
      this.pushMessage(serverId, buffer, makeMessage("error", parts));
      return false;
    }
    // A long line goes as parts joined with draft/multiline-concat.
    if (limits && parts.length > 1) return this.sendBatches(serverId, session, buffer, text, limits);
    return this.send(serverId, session, buffer, "message", text, parts);
  }

  /**
   * Sends a paste (lines joined with "\n") or a long line as draft/multiline batches,
   * each shown as its own Line (see multilineBatches). Each batch waits for the server
   * to confirm the batch before it (SendQueue.pushGroup). Refuses a paste of
   * more than MAX_MULTILINE_PASTE_LINES lines.
   */
  private sendBatches(serverId: string, session: Session, buffer: string, text: string, limits: MultilineLimits): boolean {
    const batches = this.batchesFor(session, buffer, text, limits);
    if (typeof batches === "string") {
      this.pushMessage(serverId, buffer, makeMessage("error", batches));
      return false;
    }
    if (!this.mayTalkIn(serverId, buffer)) return false;
    if (this.secure.required(serverId, buffer)) return this.secure.send(serverId, buffer, "message", text);
    for (const batch of batches) this.outbox.sendMultiline(serverId, session, buffer, batch);
    this.typing.sentMessage(serverId, buffer);
    return true;
  }

  /** The batches `text` goes out as (see multilineBatches), or why it can't go. */
  private batchesFor(session: Session, buffer: string, text: string, limits: MultilineLimits): MultilinePart[][] | string {
    const lines = splitForMultiline(session, buffer, text, limits.maxBytes);
    if (typeof lines === "string") return lines;
    if (lines.length > MAX_MULTILINE_PASTE_LINES) return pasteTooLong(lines.length, MAX_MULTILINE_PASTE_LINES);
    return multilineBatches(lines, limits);
  }

  /**
   * Shows a chat line and sends it: every message and action goes through here, typed,
   * pasted, /me or /msg. Not to a channel you were kicked from: that says why instead.
   */
  private send(
    serverId: string,
    session: Session,
    target: string,
    kind: ChatKind,
    text: string,
    parts: readonly string[],
  ): boolean {
    if (!this.mayTalkIn(serverId, target)) return false;
    // PROTOTYPE e2e: /me, /msg and /notice to an encrypted DM too.
    if (this.secure.required(serverId, target)) return this.secure.send(serverId, target, kind === "notice" ? "notice" : kind, text);
    this.outbox.send(serverId, session, target, kind, text, parts);
    this.typing.sentMessage(serverId, target);
    return true;
  }

  /** False, with the reason shown, for a channel you were kicked from or must join first. */
  private mayTalkIn(serverId: string, target: string): boolean {
    const why = this.whyNotTalk(serverId, target);
    if (why) this.pushMessage(serverId, target, makeMessage("error", why));
    return !why;
  }

  /**
   * Why no message can go from `buffer` (not connected, or *status), as the line to
   * show, or undefined. A DCC chat and the demo don't ask: they need no server.
   */
  private whyNotSend(serverId: string, buffer: string): { kind: "error" | "system"; text: string } | undefined {
    const server = this.servers.get(serverId);
    if (!server || !this.liveSession(serverId) || server.status !== "connected") {
      return { kind: "error", text: notConnectedText(server) };
    }
    if (buffer === STATUS_BUFFER) {
      return {
        kind: "system",
        text: "Messages can't be sent from *status. Join a channel with /join #channel, or open a DM with /msg <nick>.",
      };
    }
    return undefined;
  }

  /** Why you can't talk in `target` (kicked, or you must join it first), or undefined. */
  private whyNotTalk(serverId: string, target: string): string | undefined {
    const server = this.servers.get(serverId);
    const buf = server?.buffers[this.bufferKey(serverId, target)];
    if (!server || !buf) return undefined;
    if (buf.kicked) return kickedText(buf.name);
    if (buf.joinOnEnter) return joinOnEnterText(buf.name, server.name);
    return undefined;
  }

  /**
   * PROTOTYPE e2e: whether `line` is for SecureDms. /trust also pins certificates, so only
   * "/trust list" and "/trust <GitHub name>" in a DM are taken; a fingerprint is never a name.
   */
  private isSecureLine(serverId: string, buffer: string, line: string): boolean {
    if (/^\/(secure|untrust)(\s|$)/i.test(line) || /^\/trust\s+list\s*$/i.test(line)) return true;
    const name = /^\/trust\s+(\S+)\s*$/i.exec(line)?.[1];
    if (!name || name.includes(":") || /^[0-9a-f]{40,}$/i.test(name)) return false;
    return this.servers.get(serverId)?.buffers[this.bufferKey(serverId, buffer)]?.kind === "dm";
  }

  /** PROTOTYPE e2e: "/secure", "/secure 045433" or "/secure off", typed in `buffer`. */
  private secureCommand(serverId: string, buffer: string, line: string): "refused" | void {
    const arg = /^\/(trust|untrust)(\s|$)/i.test(line) ? line.slice(1).trim().toLowerCase() : line.replace(/^\/secure\s*/i, "").trim().toLowerCase();
    if (arg === "github") {
      void this.makeVouch(serverId, buffer);
      return;
    }
    if (arg === "trust list" || arg.startsWith("untrust")) {
      this.secure.trustCommand(serverId, buffer, arg.replace(/^trust /, ""));
      this.emit();
      return;
    }
    const buf = this.servers.get(serverId)?.buffers[this.bufferKey(serverId, buffer)];
    if (buf?.kind !== "dm") {
      this.pushMessage(serverId, buffer, makeMessage("error", "/secure works in a DM. /secure github, /trust list and /untrust work anywhere."));
      return "refused";
    }
    this.secure.command(serverId, buf.name, arg);
    this.emit();
  }

  /** PROTOTYPE e2e: the config's "e2e" and where the honk key, vouch and trust live. */
  private identity?: { e2e?: { github: string; signingKey: string }; honkKey: Promise<HonkKey>; vouchPath: string };

  /** PROTOTYPE e2e: honk key, trust file and GitHub vouch, kept in `dir`. */
  useIdentity(e2e: { github: string; signingKey: string } | undefined, dir: string): void {
    const honkKey = loadHonkKey(join(dir, "identity.key"));
    honkKey.catch((e: unknown) => this.addAppNotice(`Encrypted DMs are off: ${(e as Error).message}`));
    const vouchPath = join(dir, "vouch.json");
    this.identity = { e2e, honkKey, vouchPath };
    const readVouch = (): Vouch | undefined => {
      try {
        return JSON.parse(readFileSync(vouchPath, "utf8")) as Vouch;
      } catch {
        return undefined;
      }
    };
    this.secure.setIdentity(honkKey, fileTrust(join(dir, "trusted-keys.json"), (msg) => this.addAppNotice(msg)), {
      vouch: () => {
        const v = readVouch();
        return v ? packVouch(v) : undefined;
      },
    });
    if (e2e && !readVouch()) this.addAppNotice(`Your config has "e2e" "github", but there is no GitHub vouch yet. Type /secure github once to make it.`);
  }

  /** PROTOTYPE e2e: /secure github. Signs this honk's key once with the config's SSH key. */
  private async makeVouch(serverId: string, buffer: string): Promise<void> {
    const say = (text: string, kind: "system" | "error" = "system") => {
      this.pushMessage(serverId, buffer, makeMessage(kind, text, { secureNote: true }));
      this.emit();
    };
    const id = this.identity;
    if (!id?.e2e) return say('Add "e2e": {"github": "your-name", "signingKey": "~/.ssh/id_ed25519.pub"} to the config first.', "error");
    const { github, signingKey } = id.e2e;
    try {
      checkOpenSsh();
      const pub = parseAuthorizedKey(readFileSync(signingKey, "utf8"));
      if (!pub) throw new Error(`${signingKey} is not an SSH public key`);
      const fingerprint = `SHA256:${createHash("sha256").update(pub.blob).digest("base64").replace(/=+$/, "")}`;
      say(`Asking GitHub about user ${github}...`);
      const user = await githubUserByName(github);
      const kind = await githubListsKey(user.login, pub.blob);
      if (!kind) {
        return say(`Your key ${fingerprint} is not on GitHub user ${user.login}. Add it at github.com/settings/keys, as a signing key, then type /secure github again.`, "error");
      }
      const me = await id.honkKey;
      const message = vouchMessage(me.pub, "github.com", user.id);
      const sig = await sshSign(signingKey, message);
      if (!(await verifySshsig(sig, message))) throw new Error("the signature did not check out");
      const vouch: Vouch = { host: "github.com", id: user.id, login: user.login, sig: Buffer.from(sig).toString("base64url") };
      writeFileSync(id.vouchPath, JSON.stringify(vouch, null, 2), { mode: 0o600 });
      say(`Vouch saved: this honk's key belongs to GitHub user ${user.login} (${user.id}), signed by ${fingerprint} (${kind} key).${kind === "login" ? " A signing key is better: GitHub deletes login keys that go unused for a year." : ""}`);
    } catch (e) {
      say(`No vouch made: ${(e as Error).message}.${/passphrase|agent/i.test((e as Error).message) ? ` Is the key in ssh-agent? Run: ssh-add ${signingKey.replace(/\.pub$/, "")}` : ""}`, "error");
    }
  }

  /**
   * PROTOTYPE e2e: keep the DMs that must stay encrypted in `path` (never keys), and
   * restore the ones already there: they refuse plain text until /secure or /secure off.
   */
  useSecureStore(path: string): void {
    try {
      const saved = JSON.parse(readFileSync(path, "utf8")) as SavedSession[];
      if (Array.isArray(saved)) this.secure.restore(saved);
    } catch {
      // No file yet.
    }
    this.secureStore = {
      save: (entries) => {
        try {
          writeFileSync(path, JSON.stringify(entries, null, 2), { mode: 0o600 });
        } catch (err) {
          this.addAppNotice(`could not save ${path}: ${(err as Error).message}`);
        }
      },
    };
  }

  /**
   * PROTOTYPE e2e: the one gate every outgoing line passes (Session's blockLine). Plain
   * PRIVMSG, NOTICE, TAGMSG (typing) and MARKREAD to a nick whose DM must stay encrypted
   * never go out; only SecureDms' own lines do. "ben,carol" is checked per target.
   */
  private blocksLine(serverId: string, body: string): boolean {
    if (this.secure.sending) return false;
    const m = /^(PRIVMSG|NOTICE|TAGMSG|MARKREAD) (\S+)/i.exec(body);
    if (!m) return false;
    const targets = m[2]!.split(",").filter((t) => this.secure.required(serverId, t));
    if (!targets.length) return false;
    const command = m[1]!.toUpperCase();
    // A typing notice, a read marker or a CTCP reply goes quietly; a line you wrote says why.
    if ((command === "PRIVMSG" || command === "NOTICE") && !body.includes(" :\x01")) {
      for (const t of targets) {
        this.pushMessage(serverId, t, makeMessage("error", `Not sent: the DM with ${t} is encrypted, and this would go in plain text. Type /secure off in that DM first.`, { secureNote: true }));
      }
      this.emit();
    }
    return true;
  }

  /**
   * Runs a slash command ("/join #x", "/connect") on a server that may not be the active
   * one, as if typed in its `buffer` (its *status when left out). The omnibox uses it for
   * rows such as "Join #x on beta", and "Kick alice" in the channel she was clicked in.
   * Replies go to the buffer you are in, named after the server, so you see them.
   */
  runCommandOn(serverId: string, line: string, buffer = STATUS_BUFFER): "quit" | "refused" | void {
    if (!this.servers.has(serverId) || !line.startsWith("/")) return;
    if (this.isSecureLine(serverId, buffer, line)) return this.secureCommand(serverId, buffer, line);
    return this.commands.run(line.slice(1), { serverId, buffer });
  }

}
