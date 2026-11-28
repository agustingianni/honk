import { describe, expect, test } from "bun:test";
import { fakeClock } from "../../fakeClock.ts";
import { parseMessage } from "./message.ts";
import { canLabel, DisconnectedError, ReplyError, Requests, RequestTimeoutError } from "./requests.ts";
import { Stream } from "./stream.ts";

function setup(labels: boolean) {
  const clock = fakeClock();
  const sent: string[] = [];
  const stream = new Stream(clock.now, (e) => {
    throw e;
  });
  // The line is sent at once: the timeout starts.
  const req: Requests = new Requests(
    (l) => {
      sent.push(l);
      req.sent(l);
    },
    clock,
    () => labels,
  );
  stream.listen(req.onIncoming);
  const feed = (...lines: string[]) => {
    for (const l of lines) {
      const m = parseMessage(l);
      if (m) stream.receive(m);
    }
  };
  return { clock, sent, req, feed };
}

describe("request", () => {
  test("labeled: the waiter exists before the line is sent; replies in reverse order", async () => {
    const { req, sent, feed } = setup(true);
    const a = req.request("CHATHISTORY", ["BEFORE", "#c", "*", "10"]);
    const b = req.request("CHATHISTORY", ["LATEST", "#c", "*", "10"]);
    expect(sent).toEqual(["@label=h1 CHATHISTORY BEFORE #c * 10", "@label=h2 CHATHISTORY LATEST #c * 10"]);
    feed("@label=h2 BATCH +x chathistory #c", "@batch=x PRIVMSG #c :two", "BATCH -x");
    feed("@label=h1 BATCH +y chathistory #c", "@batch=y PRIVMSG #c :one", "BATCH -y");
    const [ra, rb] = await Promise.all([a, b]);
    expect(ra.kind === "batch" && ra.batch.ref).toBe("y");
    expect(rb.kind === "batch" && rb.batch.ref).toBe("x");
  });

  test("a labeled FAIL rejects; ACK resolves; one labeled line resolves", async () => {
    const { req, feed } = setup(true);
    const f = req.request("CHATHISTORY", ["BEFORE", "#nope", "*", "1"]);
    const k = req.request("MARKREAD", ["#c"]);
    const w = req.request("WHOIS", ["bob"]);
    feed(
      "@label=h1 FAIL CHATHISTORY INVALID_TARGET BEFORE #nope :no",
      "@label=h2 ACK",
      "@label=h3 :s 401 me bob :No such nick",
    );
    await expect(f).rejects.toBeInstanceOf(ReplyError);
    expect((await k).kind).toBe("ack");
    expect((await w).kind).toBe("line");
  });

  test("unlabeled: the match function decides; FAIL <command> rejects the oldest", async () => {
    const { req, sent, feed } = setup(false);
    const a = req.request("CHATHISTORY", ["LATEST", "#rust", "*", "5"], {
      match: (r) => r.kind === "batch" && r.batch.params[0] === "#rust",
    });
    const b = req.request("CHATHISTORY", ["LATEST", "#x", "*", "5"], { match: () => false });
    expect(sent[0]).toBe("CHATHISTORY LATEST #rust * 5");
    feed("BATCH +1 chathistory #honk", "BATCH -1", "BATCH +2 chathistory #rust", "BATCH -2");
    const ra = await a;
    expect(ra.kind === "batch" && ra.batch.ref).toBe("2");
    feed(":s FAIL CHATHISTORY MESSAGE_ERROR LATEST #x :boom");
    await expect(b).rejects.toBeInstanceOf(ReplyError);
  });

  test("never labeled: JOIN of several channels, PART, PRIVMSG to several targets, LIST", async () => {
    expect([
      canLabel("JOIN", ["#a,#b"]),
      canLabel("JOIN", ["#a"]),
      canLabel("PART", ["#a"]),
      canLabel("PRIVMSG", ["a,b", "x"]),
      canLabel("LIST", []),
    ]).toEqual([false, true, false, false, false]);
    const { req } = setup(true);
    await expect(req.request("PART", ["#a"])).rejects.toBeInstanceOf(TypeError);
  });

  test("timeout, abort, disconnect", async () => {
    const { req, clock } = setup(true);
    const t = req.request("WHO", ["#big"], { timeoutMs: 50 });
    const ac = new AbortController();
    const a = req.request("WHOIS", ["dave"], { signal: ac.signal });
    const d = req.request("WHOIS", ["erin"]);
    clock.advance(50);
    ac.abort(new Error("buffer closed"));
    req.rejectAll(new DisconnectedError("gone"));
    await expect(t).rejects.toBeInstanceOf(RequestTimeoutError);
    await expect(a).rejects.toThrow("buffer closed");
    await expect(d).rejects.toBeInstanceOf(DisconnectedError);
    expect(req.size).toBe(0);
    expect(clock.active()).toBe(0);
  });
});
