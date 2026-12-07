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
  type JoinResult,
  type SessionOptions,
  type SessionState,
  type Timeouts,
  type Trace,
} from "./session.ts";
export { READ_MARKER_CAP } from "./registration.ts";
export type { RefusedJoin } from "./channels.ts";
export type { IdentifySkipped, ProtocolEvent, Snapshot } from "./events.ts";
export type { Fatal } from "./registration.ts";
export { formatMessage, InvalidLineError, nickOf, parseTimestampParam, timestampParam, type Message } from "./message.ts";
export { batchOf, historyOf, linesOf, HISTORY_TYPES, type Batch, type Line } from "./stream.ts";
export { parseCtcp, type Ctcp, type Known, type ViewOf } from "./view.ts";
export { batchText, clampLimit, fetchHistory, historyMessages, multilineMessage, MULTILINE_BATCH, type HistoryCommand, type HistoryMessage } from "./history.ts";
export {
  DisconnectedError,
  ReplyError,
  RequestTimeoutError,
  type Reply,
  type RequestOptions,
} from "./requests.ts";
export { multilineBatches, multilineLimits, multilineLines, multilineParts, type MultilineLimits, type MultilinePart } from "./multiline.ts";
export { byteLength, type ChannelJoin, type SelfPrefix } from "./splitter.ts";
export { isMarker, type Rate, type Window, type Lane } from "./sendQueue.ts";
export { fileStsStore, memoryStsStore, type StsStore } from "./sts.ts";
export { tcpTransport, type Transport } from "./transport.ts";
export type { Caps, Isupport } from "./isupport.ts";
export { DEFAULT_STATUSMSG } from "./isupport.ts";
