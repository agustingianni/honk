import type { ChannelList } from "./irc/channelList.ts";
import type { Casemapping } from "./irc/protocol/casemapping.ts";
import type { KeyBrand, Param } from "./irc/protocol/message.ts";
import type { LogSettings } from "./log/log.ts";
import type { Bouncer } from "./irc/protocol/session.ts";
import type { AuthMethod } from "./irc/protocol/sasl.ts";

export interface ServerConfig {
  id: string;
  name?: string;
  via?: string;
  host: string;
  port?: number;
  tls?: boolean;
  nick: string;
  /** Nicks to try at login, in order, when `nick` is refused, before honk adds "_" to it (#364). */
  altNicks?: string[];
  /**
   * When the server refused `nick` at login, take it back once MONITOR says it is free,
   * such as when your ghost times out. On unless false (#469).
   */
  regainNick?: boolean;
  username?: string;
  realname?: string;
  password?: string;
  /** A command, such as ["pass", "show", "libera"], whose first line of output is `password` (#429). */
  passwordCommand?: string[];
  serverPassword?: string;
  /** The same as passwordCommand, for `serverPassword`. */
  serverPasswordCommand?: string[];
  authMethod?: AuthMethod;
  /** Send `password` or `serverPassword` without TLS, to a host that is not this machine (#153). */
  allowPlaintextPassword?: boolean;
  channels?: string[];
  /**
   * The keys of `channels`, by name: from the "key" of a channel in the config file, or
   * from state.json for a server honk remembers. honk joins each channel with its key.
   */
  channelKeys?: Record<string, string>;
  autoConnect?: boolean;
  /** Buffer names this Server never writes to the Log, such as "#secret". */
  logExclude?: string[];
  /**
   * Words that make a channel line a Mention on this Server, like your nick does. They
   * add to the top-level `highlights` (#362).
   */
  highlights?: string[];
  /**
   * Whose lines honk hides on this Server (#361): a nick or a nick!user@host mask, then
   * the types, such as ["spambot", "*!*@1.2.3.4 ctcp"]. See src/irc/ignore.ts.
   */
  ignore?: string[];
  /**
   * Bridge bots on this Server (#769), by nick, such as ["d"]. Their "<alice> hi" lines
   * in a channel show as from alice.
   * See src/irc/bridges.ts.
   */
  bridges?: string[];
  /** Slash commands run after each login, before the channels are joined (#363). */
  onConnect?: string[];
  /**
   * The SHA-256 fingerprint of the server's own certificate, "6C:BA:...". It replaces the
   * certificate checks for this server, for a bouncer with a self-signed certificate (#180).
   */
  tlsFingerprint?: string;
  /**
   * The host name honk sends as SNI and checks the certificate against, when it is not
   * `host`, such as "irc.libera.chat" behind "ssh -L" to 127.0.0.1 (#489).
   */
  tlsServerName?: string;
  /** Paths to a client certificate and its key (PEM), shown in the TLS handshake for saslExternal (#157). */
  tlsCert?: string;
  tlsKey?: string;
  /** The PEM text of `tlsCert` and `tlsKey`, read when the config loads. Never saved. */
  clientCert?: { cert: string; key: string };
  /** A SOCKS5, HTTP or HTTPS proxy URL for this server, over the top-level `proxy` (#377, #516, #541). See src/irc/protocol/socks5.ts. */
  proxy?: string;
  /**
   * Image previews on this server (#545). "off" turns them off here only, such as for a
   * bouncer that connects on to an onion. "click" never turns them on against a top-level
   * "off". /reload applies it without a reconnect. See src/images/previewRoute.ts.
   */
  images?: { preview: ImagePreviewMode };
}

export interface AppConfig {
  servers: ServerConfig[];
  /**
   * Desktop notifications for mentions and DMs. On unless set to false. A protocol name
   * ("osc9", "osc777" or "osc99") forces that escape sequence, for terminals honk can't
   * detect. Any other value is kept so startup can warn about it. See src/notifyProtocol.ts.
   */
  notifications?: boolean | string;
  /**
   * Ring the terminal bell for a mention or a DM you did not see. Off unless set to
   * true. See src/bell.ts.
   */
  bell?: boolean;
  /** Color theme id, such as "nord". See src/themes/index.ts. */
  theme?: string;
  /**
   * Mouse capture: clicks, the hand pointer and wheel scrolling. On unless set
   * to false, in the config file or with --no-mouse. With it off, a plain drag
   * selects text in the terminal, and tmux copy mode works on honk's pane.
   */
  mouse?: boolean;
  /**
   * Draw only ASCII symbols, in the config file or with --ascii. When unset,
   * honk decides from TERM. See src/ui/glyphs.ts.
   */
  ascii?: boolean;
  /**
   * The most cells the nick column in the chat takes. The column fits the
   * longest nick in the buffer, from 8 cells up to this. 16 when unset.
   */
  nickColumnMax?: number;
  /**
   * A paste of more lines than this asks first: "Paste 40 lines as 3 messages? Enter:
   * yes, Esc: no". 5 when unset; 0 never asks.
   */
  pasteConfirmLines?: number;
  /**
   * Draws the nicks and channel names in a message in their colors: a nick in its
   * color from the user list, a channel in the channel color. True when unset.
   */
  colorNamesInText?: boolean;
  /**
   * Which join, part and quit lines a channel shows: "all" (the default), "smart"
   * (only those of people who talked within 10 minutes of the line), or "none".
   * See quietEvents in src/ui/eventRuns.ts.
   */
  joinPart?: JoinPartMode;
  /**
   * Whether the headers, the input bar and the status bar keep a row of padding above and below:
   * "comfortable" keeps it, "compact" drops it, and "auto" (the default) drops it on a
   * screen with fewer than 30 rows. See isCompact in src/ui/display.ts.
   */
  density?: Density;
  /**
   * The time on each chat line, such as "HH:mm:ss", in the config file or with
   * --timestamps. An unknown format is kept so startup can warn about it. See
   * src/ui/timeFormat.ts.
   */
  timestamps?: string;
  /** A terminal narrower than this many columns shows no time on chat lines. 0: always shows it. */
  hideTimeBelow?: number;
  /** The Log of your chats on disk. See src/log/log.ts. */
  logs?: LogSettings;
  /**
   * The keys of honk's actions, where they differ from the defaults, as the file has
   * them. The keys are the Client's: it checks them with readKeys in src/keyConfig.ts.
   */
  keys?: unknown;
  /**
   * Words that make a channel line a Mention on every Server, like your nick does, such
   * as ["honk", "deploy failed"]. Matched as whole words, ignoring case (#362).
   */
  highlights?: string[];
  /**
   * Answer the CTCP queries VERSION, CLIENTINFO, PING and TIME sent to you. On
   * unless set to false. See src/irc/ctcpReplies.ts.
   */
  ctcpReplies?: boolean;
  /** Count a bot's lines in the unread count: true when unset. A Mention still marks the row (#378). */
  countBotUnread?: boolean;
  /**
   * Show the buffer on screen and the mentions waiting in the terminal title. On
   * unless set to false. See src/terminalTitle.ts.
   */
  title?: boolean;
  /**
   * Tell the terminal, with an OSC 7501 program status, while a mention or a DM waits
   * unread. On unless set to false. See src/programStatus.ts.
   */
  programStatus?: boolean;
  /** The time a CTCP TIME reply tells: "utc" (unset) or "local", which gives your time zone. */
  ctcpTime?: CtcpTime;
  /**
   * The command a clicked link opens with, such as ["/usr/bin/open", "-a", "Safari"]: honk
   * adds the URL as one more word and runs it with no shell. false: a click opens
   * nothing. Unset: open or xdg-open (#515). See src/openUrl.ts.
   */
  linkCommand?: string[] | false;
  /**
   * Send typing notices (`+typing`) to the channel or DM you type in: off when unset
   * (ADR 0007, #190). Other people's typing shows either way.
   */
  sendTyping?: boolean;
  /**
   * The status bar shows the lag to the active server when it is above this many
   * seconds: 1 when unset. 0 shows it always, false never. honk measures it either way.
   */
  lagThreshold?: number | false;
  /**
   * DCC: files and chats that other people offer you, straight from their computer.
   * Off unless "dcc": { "enabled": true }, since accepting shows the sender your IP
   * address (docs/adr/0007). See src/irc/dcc/dcc.ts.
   */
  dcc?: DccSettings;
  /**
   * A SOCKS5, HTTP or HTTPS proxy URL, such as "socks5h://127.0.0.1:9050" for Tor,
   * "http://proxy.example:3128" or "https://proxy.example", that every server without
   * its own `proxy` connects through (#377, #516, #541). See src/irc/protocol/socks5.ts and httpProxy.ts.
   */
  proxy?: string;
  /**
   * Previews of image links in messages. See src/images/ and ImageSettings. Left out,
   * honk shows a placeholder line under an image link and loads nothing until you
   * click it or type /preview.
   */
  images?: Partial<ImageSettings>;
  /**
   * The config file: the one honk read, or the --config path even if that file
   * does not exist yet. Settings saved from the UI go there. Set by loadConfig,
   * never read from the file.
   */
  path?: string;
}

export type ConnectionStatus =
  | "disconnected"
  | "connecting"
  | "reconnecting"
  | "connected"
  | "error";

export type MessageKind =
  | "message"
  | "action"
  | "notice"
  | "system"
  | "join"
  | "part"
  | "error";

/**
 * The display keys of the config that App takes, as one prop, with their values filled
 * in. They are part of the display settings that belong to one Client (docs/adr/0008);
 * the others, such as the theme and ascii, are applied before App renders. The file
 * keeps these at the top level, such as { "density": "compact" }. A new key goes here,
 * in AppConfig, and in SETTINGS and DISPLAY_KEYS (src/settings.ts);
 * App's callers pass it on by themselves.
 */
export type AppDisplay = Required<Pick<AppConfig, "nickColumnMax" | "joinPart" | "lagThreshold" | "density" | "pasteConfirmLines" | "colorNamesInText">>;

/** The values of the "joinPart" config key. */
export const JOIN_PART_MODES = ["all", "smart", "none"] as const;
export type JoinPartMode = (typeof JOIN_PART_MODES)[number];

/** The values of the "density" config key. */
export const DENSITIES = ["auto", "comfortable", "compact"] as const;
export type Density = (typeof DENSITIES)[number];

/**
 * The values of "images.preview": "click" (the default) shows a placeholder line under
 * an image link and loads the image only when you click it or type /preview. "off"
 * shows no placeholder, and /preview refuses: honk makes no request for an image at all.
 */
export const IMAGE_PREVIEW_MODES = ["click", "off"] as const;
export type ImagePreviewMode = (typeof IMAGE_PREVIEW_MODES)[number];

/**
 * The values of "images.protocol": how the preview draws pixels. "auto" (the default)
 * lets OpenTUI pick Kitty graphics, then Sixel, then half blocks; inside tmux honk picks
 * itself (see imageProtocolFor). "blocks" draws with Unicode half blocks and never sends
 * a Kitty or Sixel sequence, for a terminal whose graphics code you do not trust.
 */
export const IMAGE_PROTOCOLS = ["auto", "kitty", "sixel", "blocks"] as const;
export type ImageProtocol = (typeof IMAGE_PROTOCOLS)[number];

/** The "images" config key. */
export interface ImageSettings {
  preview: ImagePreviewMode;
  protocol: ImageProtocol;
}

/** The values of the "ctcpTime" setting. */
export const CTCP_TIMES = ["utc", "local"] as const;
export type CtcpTime = (typeof CTCP_TIMES)[number];

/** The "dcc" object of the config, with its defaults filled in (see DEFAULT_DCC). */
export interface DccSettings {
  /** Show DCC offers you can accept. Off: an offer only shows a line that says DCC is off. */
  enabled: boolean;
  /** The one folder received files go to, as an absolute path. "~/Downloads/honk" when unset. */
  downloads: string;
  /** The largest file honk accepts, in MB (1024 x 1024 bytes). 100 when unset. */
  maxSizeMB: number;
  /**
   * Accept offers from addresses on your own network (192.168.x.x, 10.x.x.x, fd00::/8
   * and so on) and from this computer (127.0.0.1). Off: such an offer is refused, so a
   * stranger can't make honk connect to a machine only you can reach.
   */
  allowLan: boolean;
  /**
   * The IP address a file you send is offered from, such as "203.0.113.5": the address
   * of your router, with the ports forwarded to this computer. Unset: the address of the
   * connection to the server, and passive DCC when that is a private one (see `passive`).
   */
  publicAddress?: string;
  /** The first and last port honk listens on for a file you send. [5000, 5010] when unset. */
  ports: readonly [number, number];
  /**
   * When a file you send goes by passive DCC, where the other side listens and honk
   * connects: "auto" (the default) when your address is private, "always", or "never".
   */
  passive: DccPassive;
}

/** The values of "passive" in "dcc". */
export const DCC_PASSIVE = ["auto", "always", "never"] as const;
export type DccPassive = (typeof DCC_PASSIVE)[number];

/** How someone came or went, in a join, part, or quit Event. */
export type Move = "join" | "part" | "quit";

export interface ChatMessage {
  id: string;
  msgid?: string;
  /** The row id of a Line loaded from the Log. See src/log/scrollback.ts. */
  logId?: number;
  /** In ms since the epoch, like LineTime and LogLine. */
  timestamp: number;
  /** True if `timestamp` is the server's (a time tag), not honk's clock. See src/irc/replay.ts. */
  timeFromServer: boolean;
  /**
   * The server's time, when it was too far ahead of honk's clock (a broken server
   * clock) and `timestamp` holds honk's time instead. A Replay matches by this time.
   */
  serverTime?: number;
  kind: MessageKind;
  from?: string;
  text: string;
  /** A Mention: it names your nick, one of your Highlight words, or the nick you had before a drop. See IrcManager.namesYou. */
  isMention?: boolean;
  /**
   * Someone sent it to you, not to a channel: a line in a DM or a DCC chat, or a notice
   * in an open DM. With a Mention, it makes a Line for you, which notifies.
   */
  toYou?: boolean;
  isSelf?: boolean;
  isHistory?: boolean;
  /**
   * Who came or went, in a join, part, or quit Event of someone else. A quit is a
   * "part" Line, so only this tells it apart. Runs of these fold into one line (#251).
   * `split`: the netsplit or netjoin batch it came in, such as "netsplit irc.a <-> irc.b"
   * (#177). The folded line says it, and only Events of one split fold together. The
   * Log does not keep it: Events loaded from the Log fold as plain ones.
   */
  event?: { nick: string; move: Move; split?: string };
  /**
   * A mode change in a channel ("ChanServ sets +v dave"): who set it, and the MODE
   * arguments, such as ["+v", "dave"]. The chat colors its parts (see modeSegments). It
   * does not end a run of joins, parts and quits: it shows after the folded line (see feedRows).
   */
  modeChange?: { by: string; args: readonly string[] };
  /** Who deleted it, for a Redacted line. Its text is then redactedText. */
  redactedBy?: string;
  /**
   * For a line you sent: "pending" until the server confirms it, "failed" if the
   * connection died first. Unset once confirmed. See src/irc/delivery.ts.
   */
  delivery?: "pending" | "failed";
  /**
   * A Chat line of a DCC chat, yours or the peer's. Only these show as Chat lines in a
   * DCC chat Buffer, so a server can't fake one. See IrcManager.pushMessage.
   */
  dcc?: boolean;
  /** A Chat line of a bot: its nick was a bot when it came (#378). It shows a mark. */
  bot?: boolean;
  /**
   * A Relayed line (#769): a Bridge bot posted it for someone on another network, and
   * `from` is that person's name. `bot` is the Bridge bot's nick and `text` the line as
   * the bot sent it, as the Log keeps it. See src/irc/bridges.ts.
   */
  relay?: { bot: string; text: string };
  /**
   * A system line whose nicks and channel names work as in a message: a click on
   * "#secret" in "alice invited you to #secret" joins it. Not kept in the Log.
   */
  clickableNames?: boolean;
}

export interface NickEntry {
  /** The highest rank, such as "@", shown before the nick; "" for none. */
  prefix: string;
  /**
   * Every rank the user has, in any order, such as "@+", when there is more than
   * `prefix` (the server sends them all with multi-prefix). The nick menu reads it (#27).
   */
  ranks?: string;
  nick: string;
  /** A bot (#378): its Lines get a gear, and the user list puts it under BOTS. See UserLists.markBot. */
  bot?: boolean;
  /** Away (#189): the user list dims it. See UserLists.setAway. */
  away?: boolean;
}

/** "dcc": a DCC chat, named "=bob", whose lines go straight to bob, not through the server. */
export type BufferKind = "status" | "channel" | "dm" | "dcc";

/**
 * The key of a Buffer in ServerState.buffers. Make it with bufferKey; show or send
 * BufferState.name instead.
 */
export type BufferKey = string & KeyBrand;

/**
 * A Buffer's name as the server and you spell it, such as "#Rust". Any string is one,
 * except a BufferKey: the typecheck stops a key from becoming a name. The same type as
 * a param of a line honk sends (Param), so a key never goes out either.
 */
export type BufferName = Param;

export interface BufferState {
  name: BufferName;
  kind: BufferKind;
  /** Undefined until the server tells honk the topic (332, 331, or TOPIC); "" for none. */
  topic?: string;
  messages: ChatMessage[];
  users: NickEntry[];
  unread: number;
  hasMention: boolean;
  firstUnreadId?: string;
  /** Max messages kept. Grows past the default when history is loaded, so it isn't trimmed away. */
  messageLimit?: number;
  /**
   * True once scrolling up found the Buffer at MAX_MESSAGES_WITH_HISTORY Lines, so it
   * loads no older ones from the Log. The chat pane says that search finds them.
   */
  scrollbackFull?: boolean;
  /**
   * A channel you are not in: you were kicked from it, or the server refused, for a key,
   * an invite or a ban, a JOIN that honk sent by itself (not a /join of yours) for a
   * channel of the config or of state.json. It stays open,
   * dimmed, until any JOIN of yours (a /join) brings it back, and a reconnect does not
   * join it. Text typed in it is not sent. See Membership.kick and IrcManager.openRefused.
   */
  kicked?: boolean;
  /**
   * A dimmed (`kicked`) channel that the server refused for a key (475): its input and
   * menu ask for the key, as a /join without one fails again. Any JOIN of yours, a kick,
   * or a refusal for another reason ends it. It means nothing without `kicked`.
   */
  needsKey?: boolean;
  /**
   * A channel of a link on the command line, which a web page may have chosen: honk
   * has not joined it, and joins it when you press Enter in it. Until then it is not
   * joined on a reconnect and not remembered. Any JOIN of yours ends it.
   */
  joinOnEnter?: boolean;
  /**
   * The nicks typing in this Buffer now, in the order they started, from their `+typing`
   * notices (#190). See typing.ts.
   */
  typing?: readonly string[];
}

export interface ReconnectInfo {
  attempt: number;
  nextRetryAt: number;
}

/**
 * An offline time: from the last line honk heard on a registered connection it then
 * lost, to the next registration. `to` is unset while honk is still offline.
 */
export interface OfflineTime {
  from: Date;
  to?: Date;
  /**
   * The id of the last Line of each channel and DM at the drop. Line ids are unique in
   * a run of honk, so the marker of each Buffer goes right after the one it holds. This
   * does not compare times, because Lines carry the server's clock and `from` is
   * honk's. A Buffer with no Line then shows no marker.
   */
  after: readonly string[];
  /**
   * Whether the History asked after the reconnect filled this time, by the id in `after`
   * of each Buffer that has an answer (#249). See src/irc/offlineTimes.ts.
   */
  filled?: Readonly<Record<string, OfflineFill>>;
}

/** What the History after a reconnect did for one Buffer's Offline time. */
export type OfflineFill = { kind: "filled"; lines: number } | { kind: "missing" };

export interface ServerState {
  id: string;
  name: string;
  networkName?: string;
  /**
   * The Bouncer the last connection went through, from its caps and 005. The sidebar
   * and the status bar show it after the name (see serverVia).
   */
  bouncer?: Bouncer;
  config: ServerConfig;
  status: ConnectionStatus;
  reconnectInfo?: ReconnectInfo;
  nick: string;
  /**
   * Which names the server sees as the same, from CASEMAPPING. Each connection starts
   * at the default and takes the server's 005 value. Compare names with it (see nameKey).
   */
  casemapping: Casemapping;
  /**
   * The casemapping the keys of `buffers` were made with (see bufferKey). It takes
   * `casemapping` once the connection settles it (IrcManager.settleCasemapping), not at
   * the default each connection starts from: on an ascii server, "#[x]" and "#{x}" stay
   * two Buffers across a reconnect. Not across a restart: each run starts at the default.
   */
  bufferCasemapping: Casemapping;
  /**
   * The characters a channel name starts with, from CHANTYPES. Like casemapping, each
   * connection starts at the default ("#&") and takes the server's 005 value.
   */
  chantypes: string;
  tls: boolean;
  buffers: Record<BufferKey, BufferState>;
  bufferOrder: BufferKey[];
  /** The times this Server was offline in this run of honk, oldest first. Not kept in the Log. */
  offline?: readonly OfflineTime[];
  /** What its MODE lines mean, from 005. Unset: the RFC defaults (see DEFAULT_MODE_SYNTAX). */
  modeSyntax?: ModeSyntax;
  /** The channels LIST answered, for the Channel list picker. See channelList.ts. */
  channelList?: ChannelList;
  /** The server can list channels with 1 or 2 users too: its ELIST has U. */
  canListSmall?: boolean;
  /** Set while you are away (/away, confirmed by 306): your away text, "" for none. */
  away?: string;
  /**
   * Your user modes on this connection, as letters: "iwx". From 221 and the MODE lines
   * on your nick. Unset until the server says, and again when the connection ends.
   */
  userModes?: string;
  /**
   * The round trip time of the last lag probe, in ms: a PING honk sends every 30 s.
   * Through a Bouncer, it is the lag to the Bouncer. Unset until the first PONG, and
   * again when the connection ends.
   */
  lagMs?: number;
  /** When the lag probe that has no PONG yet went (Date.now() ms). The status bar shows the wait growing. */
  lagWaitingSince?: number;
  /**
   * The channels someone invited you to on this connection, newest first, one per
   * channel. The omnibox offers to join each one. Joining the channel ends its invite,
   * and so does the end of the connection.
   */
  invites?: readonly Invite[];
  /**
   * The SHA-256 fingerprint of the certificate the last attempt rejected, when /trust
   * may pin it: "1D:B1:...". /trust with no fingerprint pins this one, and Tab after
   * /trust puts it in. Unset when the next attempt starts, and when the address changes.
   */
  rejectedFingerprint?: string;
}

/** An INVITE to you: "alice invited you to #secret". */
export interface Invite {
  channel: string;
  /** The nick that sent it. */
  by: string;
}

/** A server's ISUPPORT PREFIX, such as "(ov)@+", and CHANMODES, such as "beI,k,l,imnpst". */
export interface ModeSyntax {
  prefix: string;
  chanmodes: string;
}

/** A Buffer of a server, by its key, such as the one on screen. */
export interface ActiveBuffer {
  serverId: string;
  buffer: BufferKey;
}

/**
 * A Buffer of a server by its name, as you and the server spell it, and as state.json
 * keeps it: a key such as "#{x}" (rfc1459) no longer says whether the name had "[" or "{".
 */
export interface NamedBuffer {
  serverId: string;
  buffer: BufferName;
}

/** A newer honk release, found by the update check (src/updateCheck.ts). */
export interface UpdateNotice {
  /** The latest release tag, such as "v0.3.0". */
  latest: string;
  /** True when `honk upgrade` can replace this copy. */
  upgradeable: boolean;
}

/** The answer of a check for updates you asked for (/update). See checkForUpdateNow. */
export type UpdateAnswer =
  | { kind: "newer"; update: UpdateNotice; lines: string[] }
  | { kind: "current"; text: string }
  | { kind: "failed"; text: string };

export interface StoreSnapshot {
  servers: ServerState[];
  active: ActiveBuffer | null;
  /**
   * The Pinned buffers the sidebar shows at its top, in their order: those of the
   * servers open now. See src/irc/pins.ts.
   */
  pins: ActiveBuffer[];
  /** Shown in the status bar. Null when honk is up to date, or before the check answers. */
  update: UpdateNotice | null;
  /**
   * The Lines from honk that have no server to go to, such as the first-run Log notice
   * or a /connect error on the welcome screen. They move to the *status of the first
   * server added. See IrcManager.addAppNotice.
   */
  notices: ChatMessage[];
}
