import { expect, test } from "bun:test";
import { addBuffer, bufferKey, createBuffer, makeMessage } from "./buffers.ts";
import { bufferKindFor, STATUS_BUFFER } from "./names.ts";
import type { Line } from "./protocol/index.ts";
import { parseMessage } from "./protocol/message.ts";
import { Redactions } from "./redaction.ts";
import { MAX_EARLY_REDACTIONS } from "../log/log.ts";
import type { ServerState } from "../types.ts";

/** Redactions over one server in memory, with the REDACTs that reached the Log. */
function setup(...buffers: string[]) {
  const server = { id: "lab", nick: "goose", casemapping: "rfc1459", buffers: {}, bufferOrder: [] } as unknown as ServerState;
  for (const name of [STATUS_BUFFER, ...buffers]) addBuffer(server, createBuffer(name, bufferKindFor(name)));
  const logged: string[] = [];
  const redactions = new Redactions({
    server: () => server,
    bufferKey: (_id, name) => bufferKey(server, name),
    log: (_id, line) => void logged.push(line.msg.params[1] ?? ""),
    emit: () => {},
  });
  return { server, logged, redactions };
}

/** A raw IRC line as the protocol layer hands it over. */
const redact = (raw: string): Line => ({
  kind: "line",
  msg: parseMessage(raw)!,
  batch: undefined,
  time: 0,
  timeFromServer: false,
  encoding: "utf-8",
});
const said = (text: string, msgid: string) => makeMessage("message", text, { from: "alice", msgid });

test("a REDACT that comes before its Line deletes the Line once it comes, and only once", () => {
  const { redactions, logged } = setup("#honk");
  redactions.redact("lab", redact(":alice!a@h REDACT #honk m42"));
  expect(redactions.apply("lab", said("hunter2", "m42"))).toMatchObject({
    text: "[message deleted by alice]",
    redactedBy: "alice",
    from: "alice",
  });
  // Taken: the same msgid again, such as a Replay, is not touched.
  expect(redactions.apply("lab", said("hunter2", "m42")).text).toBe("hunter2");
  // The Log always gets it, also when no Buffer has the Line yet.
  expect(logged).toEqual(["m42"]);
});

test("a waiting REDACT is only for its own server", () => {
  const { redactions } = setup("#honk");
  redactions.redact("lab", redact(":alice!a@h REDACT #honk m42"));
  expect(redactions.apply("other", said("hunter2", "m42")).text).toBe("hunter2");
});

test(`at most ${MAX_EARLY_REDACTIONS} REDACTs wait, and the oldest goes first`, () => {
  const { redactions } = setup("#honk");
  for (let i = 0; i <= MAX_EARLY_REDACTIONS; i++) redactions.redact("lab", redact(`:alice!a@h REDACT #honk w${i}`));
  expect(redactions.apply("lab", said("first", "w0")).text).toBe("first");
  expect(redactions.apply("lab", said("second", "w1")).text).toBe("[message deleted by alice]");
});

test("a REDACT for a Line on screen deletes it there and does not wait", () => {
  const { server, redactions } = setup("#honk");
  server.buffers["#honk"] = { ...server.buffers["#honk"]!, messages: [said("hunter2", "m42")] };
  redactions.redact("lab", redact(":alice!a@h REDACT #honk m42"));
  expect(server.buffers["#honk"]!.messages.map((m) => m.text)).toEqual(["[message deleted by alice]"]);
  expect(redactions.apply("lab", said("hunter2", "m42")).text).toBe("hunter2");
});
