/**
 * /update on a real manager: it answers in the buffer on screen, a newer release shows
 * in the status bar too, and honk never asks with a proxy set (#377).
 */

import { expect, test } from "bun:test";
import { until } from "../../dev/fakeircd/testing.ts";
import type { ServerConfig, UpdateAnswer } from "../types.ts";
import { IrcManager } from "./manager.ts";

const LAB: ServerConfig = { id: "lab", name: "lab", host: "127.0.0.1", port: 1, tls: false, nick: "goose", channels: [], autoConnect: false };

function setup(answer: UpdateAnswer, config: ServerConfig = LAB) {
  const asked: boolean[] = [];
  const m = new IrcManager({
    askForUpdate: async (proxied) => {
      asked.push(proxied);
      return answer;
    },
  });
  m.addServer(config);
  m.setActive("lab", "*status");
  const texts = () =>
    (m.getSnapshot().servers[0]?.buffers["*status"]?.messages ?? []).map((x) => `${x.kind}: ${x.text}`);
  return { m, asked, texts };
}

test("a newer release: the notice lines here, and the status bar shows it", async () => {
  const { m, asked, texts } = setup({
    kind: "newer",
    update: { latest: "v0.9.0", upgradeable: true },
    lines: ["honk v0.9.0 is available (you have v0.8.0). Run: honk upgrade", "What's new in v0.9.0: https://example.org"],
  });
  m.handleInput("/update");
  await until(() => texts().some((t) => t.includes("What's new")));
  expect(asked).toEqual([false]);
  expect(texts().slice(-2)).toEqual([
    "system: honk v0.9.0 is available (you have v0.8.0). Run: honk upgrade",
    "system: What's new in v0.9.0: https://example.org",
  ]);
  expect(m.getSnapshot().update).toEqual({ latest: "v0.9.0", upgradeable: true });
});

test("the latest release already: one line, and no status bar notice", async () => {
  const { m, texts } = setup({ kind: "current", text: "honk v0.8.0 is the latest release." });
  m.handleInput("/update");
  await until(() => texts().includes("system: honk v0.8.0 is the latest release."));
  expect(m.getSnapshot().update).toBeNull();
});

test("a failed check shows as an error", async () => {
  const { m, texts } = setup({ kind: "failed", text: "Could not check for updates: offline" });
  m.handleInput("/update");
  await until(() => texts().includes("error: Could not check for updates: offline"));
});

test("a server with a proxy makes the check say it is proxied", async () => {
  const { m, asked } = setup({ kind: "current", text: "ok" }, { ...LAB, proxy: "socks5://127.0.0.1:9050" });
  m.handleInput("/update");
  await until(() => asked.length === 1);
  expect(asked).toEqual([true]);
});

test("a manager with no way to check says so", async () => {
  const m = new IrcManager();
  m.addServer(LAB);
  m.setActive("lab", "*status");
  m.handleInput("/update");
  const status = () => (m.getSnapshot().servers[0]?.buffers["*status"]?.messages ?? []).map((x) => x.text);
  await until(() => status().includes("This honk cannot check for updates."));
});
