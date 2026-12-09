/**
 * /update on a real manager: it answers in the buffer on screen, a newer release shows
 * in the status bar too, and honk never asks with a proxy set (#377).
 */

import { expect, test } from "bun:test";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { until } from "../../dev/fakeircd/testing.ts";
import type { ServerConfig, UpdateAnswer } from "../types.ts";
import { IrcManager } from "./manager.ts";
import { findBuffer } from "./buffers.ts";

const LAB: ServerConfig = { id: "lab", name: "lab", host: "127.0.0.1", port: 1, tls: false, nick: "goose", channels: [], autoConnect: false };

/** The Lines of a server's *status, as "kind: text". */
const status = (m: IrcManager, serverId = "lab") =>
  (findBuffer(m.getSnapshot().servers.find((s) => s.id === serverId), "*status")?.messages ?? []).map(
    (x) => `${x.kind}: ${x.text}`,
  );

/** A manager whose check answers `answer`, with `config` added and its *status on screen. */
function setup(answer: UpdateAnswer | Promise<UpdateAnswer>, config: ServerConfig = LAB) {
  const asked: boolean[] = [];
  const m = new IrcManager({
    askForUpdate: (proxied) => {
      asked.push(proxied);
      return Promise.resolve(answer);
    },
  });
  m.addServer(config);
  m.setActive(config.id, "*status");
  return { m, asked };
}

test("a newer release: the notice lines here, and the status bar shows it", async () => {
  const { m, asked } = setup({
    kind: "newer",
    update: { latest: "v0.9.0", upgradeable: true },
    lines: ["honk v0.9.0 is available (you have v0.8.0). Run: honk upgrade", "What's new in v0.9.0: https://example.org"],
  });
  m.handleInput("/update");
  await until(() => status(m).some((t) => t.includes("What's new")));
  expect(asked).toEqual([false]);
  expect(status(m).slice(-2)).toEqual([
    "system: honk v0.9.0 is available (you have v0.8.0). Run: honk upgrade",
    "system: What's new in v0.9.0: https://example.org",
  ]);
  expect(m.getSnapshot().update).toEqual({ latest: "v0.9.0", upgradeable: true });
});

test("the latest release already: one line, and an older notice leaves the status bar", async () => {
  const { m } = setup({ kind: "current", text: "honk v0.3.0 is the latest release." });
  m.showUpdate({ latest: "v0.4.0", upgradeable: true }, []);
  m.handleInput("/update");
  await until(() => status(m).includes("system: honk v0.3.0 is the latest release."));
  expect(m.getSnapshot().update).toBeNull();
});

test("a failed check shows as an error", async () => {
  const { m } = setup({ kind: "failed", text: "Could not check for updates: offline" });
  m.handleInput("/update");
  await until(() => status(m).includes("error: Could not check for updates: offline"));
});

test.each([
  ["an open server", false],
  ["a closed server", true],
])("a proxy on %s keeps the check from going around it (#377)", async (_, close) => {
  const { m, asked } = setup({ kind: "current", text: "ok" });
  m.addServer({ ...LAB, id: "tor", name: "tor", proxy: "socks5h://127.0.0.1:9050" });
  if (close) m.closeServer("tor");
  m.handleInput("/update");
  await until(() => asked.length === 1);
  expect(asked).toEqual([true]);
});

test("a second /update while the first waits asks GitHub once", async () => {
  let answer!: (a: UpdateAnswer) => void;
  const { m, asked } = setup(new Promise<UpdateAnswer>((resolve) => (answer = resolve)));
  m.handleInput("/update");
  m.handleInput("/update");
  await until(() => status(m).includes("system: honk is checking for updates already."));
  answer({ kind: "current", text: "honk v0.3.0 is the latest release." });
  await until(() => status(m).includes("system: honk v0.3.0 is the latest release."));
  expect(asked).toEqual([false]);
});

test("a manager with no way to check says so", async () => {
  const m = new IrcManager();
  m.addServer(LAB);
  m.setActive("lab", "*status");
  m.handleInput("/update");
  await until(() => status(m).includes("error: This honk cannot check for updates."));
});

test("the answer goes to the buffer on screen when it comes, also after you closed the one you typed it in", async () => {
  let answer!: (a: UpdateAnswer) => void;
  const { m } = setup(new Promise<UpdateAnswer>((resolve) => (answer = resolve)));
  m.addServer({ ...LAB, id: "beta", name: "beta" });
  m.handleInput("/update");
  m.closeServer("lab");
  m.setActive("beta", "*status");
  answer({ kind: "current", text: "honk v0.3.0 is the latest release." });
  await until(() => status(m, "beta").includes("system: honk v0.3.0 is the latest release."));
});

test("an /update in onConnect does not run: only one you type asks GitHub", async () => {
  const irc = await FakeIrcd.start({ network: "lab" });
  const { m, asked } = setup({ kind: "current", text: "ok" }, { ...LAB, port: irc.port, channels: ["#honk"], onConnect: ["/update"] });
  try {
    await m.connectServer("lab");
    await until(() => status(m).includes("error: /update runs only when you type it, not from onConnect."));
    expect(asked).toEqual([]);
  } finally {
    m.disconnectAll();
    await irc.stop();
  }
});
