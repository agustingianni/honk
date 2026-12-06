// @ts-nocheck -- PROTOTYPE review proof, copied as it ran
// A real IrcManager ("goose", the victim) on a FakeIrcd, plus a peer honk whose lines
// the malicious "server" can deliver, forge, reorder or inject at will.
import { FakeIrcd } from "/Users/goose/workspace/honk-e2e-proto/dev/fakeircd/server.ts";
import { until } from "/Users/goose/workspace/honk-e2e-proto/dev/fakeircd/testing.ts";
import { IrcManager } from "/Users/goose/workspace/honk-e2e-proto/src/irc/manager.ts";
import { SecureDms, type SecureHost, isSecureLine } from "/Users/goose/workspace/honk-e2e-proto/src/irc/secureDm.prototype.ts";
export { until, FakeIrcd, IrcManager, SecureDms, isSecureLine };

export interface World {
  irc: FakeIrcd;
  m: IrcManager;
  server: () => any;
  msgs: (buffer: string) => any[];
  show: (buffer: string) => string[];
  sent: () => string[];
  stop: () => Promise<void>;
}

export async function world(opts: Record<string, unknown> = {}): Promise<World> {
  const irc = await FakeIrcd.start({ network: "alpha", ...opts });
  const m = new IrcManager();
  m.addServer({ id: "alpha", name: "alpha", host: "127.0.0.1", port: irc.port, tls: false, nick: "goose", channels: ["#honk"], autoConnect: false });
  await m.connectServer("alpha");
  const server = () => m.getSnapshot().servers.find((s: any) => s.id === "alpha");
  await until(() => Boolean(server().buffers["#honk"]));
  const msgs = (buffer: string) => (server().buffers[buffer]?.messages ?? []) as any[];
  const show = (buffer: string) =>
    msgs(buffer).map((x) => {
      const label = x.kind === "message" ? x.from : x.kind === "action" ? "*" : x.kind === "notice" ? `-${x.from}-` : x.secureNote ? "[e]" : x.kind === "error" ? "!" : `(${x.kind})`;
      const pre = x.encrypted ? "[encrypted] " : x.unencrypted ? "[NOT ENCRYPTED] " : "";
      return `${label} | ${pre}${x.text}`;
    });
  // Everything goose actually put on the wire.
  const sent = () => irc.received.map((l) => l.raw);
  return { irc, m, server, msgs, show, sent, stop: async () => { m.disconnectAll(); await irc.stop(); } };
}

// Another honk ("bob"), driven through the same fake server. The server delivers its
// protocol lines to goose as a PRIVMSG from whatever source `as` returns.
export function peerHonk(w: World, as = () => "bob") {
  const notes: string[] = [];
  const chat: { text: string; self: boolean }[] = [];
  const host: SecureHost = {
    sendRaw: (_s, _p, text) => { w.irc.sendRaw(`:${as()}!b@h PRIVMSG goose :${text}`); return true; },
    room: () => 400,
    showChat: (_s, _p, _k, text, self) => { chat.push({ text, self }); },
    note: (_s, _p, text) => { notes.push(text); },
    fold: (_s, n) => n.toLowerCase(),
  };
  const dms = new SecureDms(host);
  let seen = 0;
  const timer = setInterval(() => {
    for (; seen < w.irc.received.length; seen++) {
      const l = w.irc.received[seen];
      if (l && l.command === "PRIVMSG" && isSecureLine(l.params[1] ?? "")) dms.incoming("srv", "goose", l.params[1]!, false);
    }
  }, 5);
  const code = () => notes.map((n) => /: (\d{3} \d{3})\. Then type/.exec(n)?.[1]).filter(Boolean).at(-1) as string | undefined;
  return { dms, notes, chat, code, stop: () => clearInterval(timer) };
}

// The code honk showed goose in a buffer (the "Read this code" note).
export const codeIn = (w: World, buffer: string) =>
  w.msgs(buffer).filter((x) => x.secureNote).map((x) => /: (\d{3} \d{3})\. Then type/.exec(x.text)?.[1]).filter(Boolean).at(-1) as string | undefined;

// Plain (non-protocol) PRIVMSG/NOTICE/TAGMSG/MARKREAD lines goose sent to `target`.
export const leaks = (w: World, target: string) =>
  w.irc.received.filter((l) => {
    if (!["PRIVMSG", "NOTICE", "TAGMSG", "MARKREAD"].includes(l.command)) return false;
    if (isSecureLine(l.params[1] ?? "")) return false;
    return (l.params[0] ?? "").split(",").some((t) => t.toLowerCase() === target.toLowerCase());
  }).map((l) => l.raw);
