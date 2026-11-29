import { describe, expect, test } from "bun:test";
import { addBuffer, bufferKey, createBuffer, mergeBuffers, putBuffer, renameBuffer } from "./buffers.ts";
import { Outbox, type OutboxHost } from "./outbox.ts";
import { bufferKindFor, STATUS_BUFFER } from "./names.ts";
import { formatMessage, type Session } from "./protocol/index.ts";
import type { LineTags } from "./ircLine.ts";
import type { ServerState } from "../types.ts";

/** The tags of an echo that came now, as lineTags gives them, with `more` on top. */
const echoTags = (more: Partial<LineTags> = {}): LineTags => ({ time: Date.now(), timeFromServer: false, ...more });

/**
 * An Outbox for one server "lab" with #rust and a DM with bob open. `delivery()` is the
 * state of each of your lines in #rust, as "text: pending", "text: failed" or "text:
 * delivered"; `delivery("bobby")` is the same for that Buffer.
 */
function setup(caps: string[] = []) {
  const server = { id: "lab", nick: "goose", casemapping: "rfc1459", buffers: {}, bufferOrder: [] } as unknown as ServerState;
  for (const name of [STATUS_BUFFER, "#rust", "bob"]) addBuffer(server, createBuffer(name, bufferKindFor(name)));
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
    logDelivered: (_id, lines) => void logged.push(...lines.map((l) => `delivered ${l.bufferName} ${l.messageId}`)),
    logEchoed: (_id, buffer, id) => void logged.push(`echoed ${buffer} ${id}`),
    timedOut: () => {},
    emit: () => {},
  };
  const outbox = new Outbox(host);
  const delivery = (buffer = "#rust") =>
    server.buffers[buffer]!.messages.map((m) => `${m.text}: ${m.delivery ?? "delivered"}`);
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
    expect(outbox.echo("lab", "#RUST", { kind: "message", text: "hi" }, echoTags({ msgid: "m1" }))).toBe(true);
    expect(delivery()).toEqual(["hi: delivered"]);
    expect(server.buffers["#rust"]!.messages[0]!.msgid).toBe("m1");
    expect(logged.map((l) => l.split(" ")[0])).toEqual(["delivered", "echoed"]);
    outbox.drop("lab");
  });

  test("an echo from a broken server clock keeps the line's time, and its server time aside (#230)", () => {
    const { server, session, outbox } = setup(["echo-message"]);
    outbox.send("lab", session, "#rust", "message", "hi", ["hi"]);
    const sentAt = server.buffers["#rust"]!.messages[0]!.timestamp;
    outbox.sent("lab", formatMessage("PRIVMSG", ["#rust", "hi"]));
    outbox.echo("lab", "#rust", { kind: "message", text: "hi" }, echoTags({ serverTime: Date.parse("2099-01-01T00:00:00Z") }));
    const line = server.buffers["#rust"]!.messages[0]!;
    expect(line.timestamp).toEqual(sentAt);
    expect(line.timeFromServer).toBeUndefined();
    // A History copy without a msgid matches it by this time (ADR 0003, rule 6).
    expect(line.serverTime).toEqual(new Date("2099-01-01T00:00:00Z"));
    outbox.drop("lab");
  });

  test("a refused line fails, and its echo no longer matches", () => {
    const { session, outbox, delivery } = setup(["echo-message"]);
    outbox.send("lab", session, "#rust", "message", "hi", ["hi"]);
    outbox.sent("lab", formatMessage("PRIVMSG", ["#rust", "hi"]));
    outbox.refused("lab", "#rust");
    expect(delivery()).toEqual(["hi: failed"]);
    expect(outbox.echo("lab", "#rust", { kind: "message", text: "hi" }, echoTags())).toBe(false);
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
    outbox.echo("lab", "#rust", { kind: "message", text: "a" }, echoTags());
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

  // A DM follows the other person to their new nick (Membership.nick). The server's
  // replies still name the nick the line was sent to.
  test("a line to a DM is delivered after the other person changes nick", () => {
    const { server, session, logged, outbox, delivery } = setup();
    outbox.send("lab", session, "bob", "message", "hi", ["hi"]);
    outbox.sent("lab", formatMessage("PRIVMSG", ["bob", "hi"]));
    outbox.sent("lab", "PING :honk-w1");
    renameBuffer(server, "bob", "bobby");
    outbox.pong("lab", "honk-w1");
    expect(delivery("bobby")).toEqual(["hi: delivered"]);
    expect(logged.map((l) => l.split(" ").slice(0, 2).join(" "))).toEqual(["delivered bobby"]);
  });

  test("a refusal for the old nick fails the line in the DM it was merged into", () => {
    const { server, session, outbox, delivery } = setup();
    addBuffer(server, createBuffer("bobby", "dm"));
    outbox.send("lab", session, "bob", "message", "hi", ["hi"]);
    outbox.sent("lab", formatMessage("PRIVMSG", ["bob", "hi"]));
    mergeBuffers(server, "bob", "bobby");
    outbox.refused("lab", "bob");
    expect(delivery("bobby")).toEqual(["hi: failed"]);
    outbox.drop("lab");
  });

  test("the echo of a line to the old nick takes over the line in the renamed DM", () => {
    const { server, session, outbox, delivery } = setup(["echo-message"]);
    outbox.send("lab", session, "bob", "message", "hi", ["hi"]);
    outbox.sent("lab", formatMessage("PRIVMSG", ["bob", "hi"]));
    renameBuffer(server, "bob", "bobby");
    expect(outbox.echo("lab", "bob", { kind: "message", text: "hi" }, echoTags({ msgid: "m1" }))).toBe(true);
    expect(delivery("bobby")).toEqual(["hi: delivered"]);
    expect(server.buffers["bobby"]!.messages[0]!.msgid).toBe("m1");
    outbox.drop("lab");
  });
});
