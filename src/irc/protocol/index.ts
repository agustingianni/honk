/**
 * honk's own IRC protocol layer (ADR 0004). What the manager needs, and nothing more.
 * The plan and its evidence: docs/research/protocol-layer.md.
 *
 * Read path: transport.ts -> framer.ts -> message.ts -> stream.ts -> session.ts -> subscribe()
 * Send path: session.ts -> splitter.ts -> sendQueue.ts -> transport.ts
 */

export {
  Session,
  describeState,
  DEFAULT_CAPS,
  DEFAULT_TIMEOUTS,
  LATER_CAPS,
  LAYER_TOKEN,
  READ_MARKER_CAP,
  type JoinResult,
  type RefusedJoin,
  type SessionOptions,
  type SessionState,
  type Timeouts,
  type Trace,
} from "./session.ts";
export type { ProtocolEvent, Snapshot } from "./events.ts";
export type { Fatal } from "./registration.ts";
export { formatMessage, InvalidLineError, nickOf, parseTimestampParam, timestampParam, type Message } from "./message.ts";
export { batchOf, historyOf, linesOf, HISTORY_TYPES, type Batch, type Line } from "./stream.ts";
export * from "./view.ts";
export { fetchHistory, historyMessages, type HistoryCommand, type HistoryMessage } from "./history.ts";
export {
  DisconnectedError,
  ReplyError,
  RequestTimeoutError,
  type Reply,
  type RequestOptions,
} from "./requests.ts";
export type { ChannelJoin, SelfPrefix } from "./splitter.ts";
export type { Rate, Window, Lane } from "./sendQueue.ts";
export { fileStsStore, memoryStsStore, type StsPolicy, type StsStore } from "./sts.ts";
export { tcpTransport, type Link, type Target, type Transport } from "./transport.ts";
export type { Caps, Isupport } from "./isupport.ts";
