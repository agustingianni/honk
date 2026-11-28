import { describe, expect, test } from "bun:test";
import { addBuffer, bufferKey, createBuffer, putBuffer } from "./buffers.ts";
import { Outbox, type OutboxHost } from "./outbox.ts";
import { bufferKindFor, STATUS_BUFFER } from "./names.ts";
import { formatMessage, type Session } from "./protocol/index.ts";
import type { ServerState } from "../types.ts";

/**
 * An Outbox for one server "lab" with #rust open. `delivery()` is the state of each of
 * your lines in #rust, as "text: pending", "text: failed" or "text: delivered".
 */
function setup(caps: string[] = []) {
  const server = { id: "lab", nick: "goose", casemapping: "rfc1459", buffers: {}, bufferOrder: [] } as unknown as ServerState;
  for (const name of [STATUS_BUFFER, "#rust"]) addBuffer(server, createBuffer(name, bufferKindFor(name)));
  const wire: string[] = [];
  const logged: string[] = [];
  const session = {
    caps: new Set(caps),
    send: (command: string, params: string[]) => void wire.push(`${command} ${params.join(" ")}`),
  } as unknown as Session;
  const host: OutboxHost = {
    server: () => server,
    show: (_id, buffer, m) => {
      const key = bufferKey(server, buffer);
      const buf = server.buffers[key]!;
      putBuffer(server, key, { ...buf, messages: [...buf.messages, m] });
    },
    logDelivered: (_id, lines) => void logged.push(...lines.map((l) => `delivered ${l.messageId}`)),
    logEchoed: (_id, _buffer, id) => void logged.push(`echoed ${id}`),
    timedOut: () => {},
    emit: () => {},
  };
  const outbox = new Outbox(host);
  const delivery = () =>
    server.buffers["#rust"]!.messages.map((m) => `${m.text}: ${m.delivery ?? "delivered"}`);
  return { server, session, wire, logged, outbox, delivery };
}

describe("Outbox", () => {
  test("a line is delivered when the PONG of the marker after it comes", () => {
    const { session, wire, logged, outbox, delivery } = setup();
    outbox.send("lab", session, "#rust", "message", "hi", ["hi"]);
    expect(wire).toEqual(["PRIVMSG #rust hi"]);
    expect(delivery()).toEqual(["hi: pending"]);
    outbox.sent("lab", formatMessage("PRIVMSG", ["#rust", "hi"]));
    outbox.sent("lab", "PING :honk-w1");
    outbox.pong("lab", "honk-w1");
    expect(delivery()).toEqual(["hi: delivered"]);
    expect(logged).toHaveLength(1);
  });

  test("a split line waits for its last part to leave the queue", () => {
    const { session, outbox, delivery } = setup();
    outbox.send("lab", session, "#rust", "message", "one two", ["one", "two"]);
    outbox.sent("lab", formatMessage("PRIVMSG", ["#rust", "one"]));
    outbox.sent("lab", "PING :honk-w1");
    outbox.pong("lab", "honk-w1");
    expect(delivery()).toEqual(["one two: pending"]);
    outbox.sent("lab", formatMessage("PRIVMSG", ["#rust", "two"]));
    outbox.sent("lab", "PING :honk-w2");
    outbox.pong("lab", "honk-w2");
    expect(delivery()).toEqual(["one two: delivered"]);
  });

  test("the echo of a one-part line delivers it, with the server's text and msgid", () => {
    const { server, session, logged, outbox, delivery } = setup(["echo-message"]);
    outbox.send("lab", session, "#rust", "message", "hi ", ["hi "]);
    outbox.sent("lab", formatMessage("PRIVMSG", ["#rust", "hi "]));
    expect(outbox.echo("lab", "#RUST", { kind: "message", text: "hi" }, { msgid: "m1" })).toBe(true);
    expect(delivery()).toEqual(["hi: delivered"]);
    expect(server.buffers["#rust"]!.messages[0]!.msgid).toBe("m1");
    expect(logged.map((l) => l.split(" ")[0])).toEqual(["delivered", "echoed"]);
    outbox.drop("lab");
  });

  test("a refused line fails, and its echo no longer matches", () => {
    const { session, outbox, delivery } = setup(["echo-message"]);
    outbox.send("lab", session, "#rust", "message", "hi", ["hi"]);
    outbox.sent("lab", formatMessage("PRIVMSG", ["#rust", "hi"]));
    outbox.refused("lab", "#rust");
    expect(delivery()).toEqual(["hi: failed"]);
    expect(outbox.echo("lab", "#rust", { kind: "message", text: "hi" }, {})).toBe(false);
    outbox.drop("lab");
  });

  test("a refusal of the first part of a split line fails that line", () => {
    const { session, outbox, delivery } = setup();
    outbox.send("lab", session, "#rust", "message", "a", ["a"]);
    outbox.sent("lab", formatMessage("PRIVMSG", ["#rust", "a"]));
    outbox.sent("lab", "PING :honk-w1");
    outbox.pong("lab", "honk-w1");
    outbox.send("lab", session, "#rust", "message", "one two three", ["one", "two", "three"]);
    // Part one left; parts two and three wait in the send queue.
    outbox.sent("lab", formatMessage("PRIVMSG", ["#rust", "one"]));
    outbox.refused("lab", "#rust");
    expect(delivery()).toEqual(["a: delivered", "one two three: failed"]);
    outbox.sent("lab", formatMessage("PRIVMSG", ["#rust", "two"]));
    outbox.sent("lab", formatMessage("PRIVMSG", ["#rust", "three"]));
    outbox.sent("lab", "PING :honk-w2");
    outbox.pong("lab", "honk-w2");
    expect(delivery()).toEqual(["a: delivered", "one two three: failed"]);
  });

  test("with echo-message, a refused split line fails, not the line echoed before it", () => {
    const { session, outbox, delivery } = setup(["echo-message"]);
    outbox.send("lab", session, "#rust", "message", "a", ["a"]);
    outbox.sent("lab", formatMessage("PRIVMSG", ["#rust", "a"]));
    outbox.send("lab", session, "#rust", "message", "one two", ["one", "two"]);
    outbox.sent("lab", formatMessage("PRIVMSG", ["#rust", "one"]));
    outbox.echo("lab", "#rust", { kind: "message", text: "a" }, {});
    outbox.refused("lab", "#rust");
    expect(delivery()).toEqual(["a: delivered", "one two: failed"]);
    outbox.drop("lab");
  });

  test("when the connection ends, lines still on their way fail", () => {
    const { session, outbox, delivery } = setup();
    outbox.send("lab", session, "#rust", "message", "left", ["left"]);
    outbox.send("lab", session, "#rust", "message", "queued", ["queued"]);
    // "left" left the queue and waits for its PONG; "queued" never left.
    outbox.sent("lab", formatMessage("PRIVMSG", ["#rust", "left"]));
    outbox.drop("lab");
    expect(delivery()).toEqual(["left: failed", "queued: failed"]);
  });
});
