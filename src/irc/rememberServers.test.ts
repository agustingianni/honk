import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { until } from "../../dev/fakeircd/testing.ts";
import { IrcManager } from "./manager.ts";
import { STATUS_BUFFER } from "./names.ts";
import { findBuffer } from "./buffers.ts";

/** The servers added with /connect or --server, which honk remembers in state.json (docs/adr/0006). A link's server is not. */

let irc: FakeIrcd;
let m: IrcManager;

const ID = "127.0.0.1";
const server = (id: string) => m.getSnapshot().servers.find((s) => s.id === id);
const texts = (id: string) => findBuffer(server(id), STATUS_BUFFER)?.messages.map((x) => x.text) ?? [];
const connected = (id: string) => server(id)?.status === "connected";
const remembered = () => m.rememberedServers();
/** The Lines on the welcome screen, after the last server closed. */
const notices = () => m.getSnapshot().notices.map((x) => x.text);

beforeEach(async () => {
  irc = await FakeIrcd.start({ network: "Wargames" });
  m = new IrcManager();
});

afterEach(async () => {
  m.disconnectAll();
  await irc.stop();
});

/** /connect to the fake server, from the welcome screen, and wait for #honk. */
async function connect(extra = "#honk"): Promise<void> {
  m.handleInput(`/connect -notls 127.0.0.1 ${irc.port} ${extra}`);
  await until(() => Boolean(findBuffer(server(ID), "#honk")));
}

test("a server added with /connect is remembered after its first login, without a password", async () => {
  m.handleInput(`/connect -notls 127.0.0.1 ${irc.port} #honk`);
  expect(remembered()).toEqual([]);
  await until(() => Boolean(findBuffer(server(ID), "#honk")));
  expect(remembered()).toEqual([
    { id: ID, host: ID, port: irc.port, tls: false, nick: server(ID)!.nick, channels: ["#honk"], name: "Wargames", connect: true },
  ]);
  expect(texts(ID)).toContain(
    "honk will remember 127.0.0.1 and connect to it at the next start.\nTo keep it in your config file, type:\n  /save\nTo forget it, type this here:\n  /close",
  );
});

test("a server that never logs in is not remembered", async () => {
  await irc.stop();
  m.handleInput(`/connect -notls 127.0.0.1 ${irc.port}`);
  await until(() => texts(ID).some((t) => t.includes("Connection problem") || t.includes("refused")));
  expect(server(ID)).toBeDefined();
  expect(remembered()).toEqual([]);
  irc = await FakeIrcd.start({ network: "Wargames" });
});

test("its channels follow /join and /part", async () => {
  await connect();
  m.runCommandOn(ID, "/join #rust");
  await until(() => Boolean(findBuffer(server(ID), "#rust")));
  expect(remembered()[0]?.channels).toEqual(["#honk", "#rust"]);
  m.runCommandOn(ID, "/part #honk");
  await until(() => !findBuffer(server(ID), "#honk"));
  expect(remembered()[0]?.channels).toEqual(["#rust"]);
});

test("a RENAME onto a channel you closed before keeps the new name among its channels", async () => {
  await connect();
  m.runCommandOn(ID, "/join #goose");
  await until(() => Boolean(findBuffer(server(ID), "#goose")));
  m.close(ID, "#goose");
  await until(() => irc.clientList()[0]?.channels.includes("#goose") === false);
  // As raw: fakeircd keeps the empty #goose, and would refuse the name.
  irc.sendRaw(":alice!a@h RENAME #honk #goose :moved");
  await until(() => Boolean(findBuffer(server(ID), "#goose")));
  expect(remembered()[0]?.channels).toEqual(["#goose"]);
});

test("/disconnect makes it come back disconnected; quitting honk does not", async () => {
  await connect();
  m.disconnectAll();
  expect(remembered()[0]?.connect).toBe(true);
  m.runCommandOn(ID, "/connect");
  await until(() => connected(ID));
  m.runCommandOn(ID, "/disconnect");
  expect(remembered()[0]?.connect).toBe(false);
  m.runCommandOn(ID, "/connect");
  expect(remembered()[0]?.connect).toBe(true);
});

test("/close forgets it and says how to add it again; /connect brings it back, remembered at its login", async () => {
  await connect();
  m.runCommandOn(ID, "/close");
  await until(() => server(ID) === undefined);
  expect(remembered()).toEqual([]);
  await Bun.sleep(0); // the snapshot comes in a microtask
  expect(notices()).toContain("honk forgot 127.0.0.1.\nTo add it again, type:\n  /connect 127.0.0.1");
  m.handleInput(`/connect -notls 127.0.0.1 ${irc.port}`);
  await until(() => remembered().length === 1);
  expect(remembered()[0]?.channels).toEqual(["#honk"]);
});

test("a server from state.json is remembered at once, and one saved as off stays off", async () => {
  const config = { id: ID, host: ID, port: irc.port, tls: false, nick: "goose", channels: ["#honk"], autoConnect: false };
  m.addServer(config, [], {}, "remembered");
  await Bun.sleep(0); // the snapshot comes in a microtask
  expect(server(ID)?.status).toBe("disconnected");
  expect(remembered()).toEqual([
    { id: ID, host: ID, port: irc.port, tls: false, nick: "goose", channels: ["#honk"], connect: false },
  ]);
  // Not said again: it is remembered already.
  m.runCommandOn(ID, "/connect");
  await until(() => connected(ID));
  expect(texts(ID).some((t) => t.startsWith("honk will remember"))).toBe(false);
  expect(remembered()[0]?.connect).toBe(true);
});

describe("a server a link opened (honk irc://host), which honk never remembers", () => {
  const config = { id: ID, host: ID, tls: false, nick: "goose", channels: ["#honk"] };

  test("a new one is not remembered after its login, and honk says so once, with how to keep it", async () => {
    m.addServer({ ...config, port: irc.port }, [], {}, "link");
    await until(() => Boolean(findBuffer(server(ID), "#honk")));
    expect(remembered()).toEqual([]);
    const told = () => texts(ID).filter((t) => t.startsWith("honk will not open")).length;
    expect(told()).toBe(1);
    // Said once, not at each login.
    m.runCommandOn(ID, "/disconnect");
    m.runCommandOn(ID, "/connect");
    await until(() => texts(ID).filter((t) => t.startsWith("Connected to")).length === 2);
    expect(told()).toBe(1);
  });

  test("closed with Alt+W and brought back with /connect, it is still not remembered", async () => {
    m.addServer({ ...config, port: irc.port }, [], {}, "link");
    await until(() => connected(ID));
    m.closeServer(ID);
    await until(() => server(ID) === undefined);
    m.handleInput(`/connect -notls 127.0.0.1 ${irc.port}`);
    await until(() => texts(ID).some((t) => t.startsWith("Connected to")));
    expect(remembered()).toEqual([]);
  });

  test("on a remembered server, honk saves what it remembered, not the link's nick and channels", async () => {
    m.addServer({ ...config, port: irc.port, nick: "evil", channels: ["#honk"] }, [], {}, "remembered", { savedNick: "goose", savedConnect: true });
    m.waitToJoin(ID, ["#rust"]);
    await until(() => (findBuffer(server(ID), "#honk")?.users.length ?? 0) > 0);
    expect(server(ID)?.nick).toBe("evil");
    expect(remembered()).toEqual([
      { id: ID, host: ID, port: irc.port, tls: false, nick: "goose", channels: ["#honk"], name: "Wargames", connect: true },
    ]);
    // Alt+W closes it for this run: still saved as honk remembered it.
    m.closeServer(ID);
    expect(remembered()).toEqual([{ id: ID, host: ID, port: irc.port, tls: false, nick: "goose", channels: ["#honk"], connect: true }]);
  });

  test("a server saved as off stays saved as off, though the link connects it", async () => {
    m.addServer({ ...config, port: irc.port }, [], {}, "remembered", { savedNick: "goose", savedConnect: false });
    await until(() => connected(ID));
    expect(remembered()[0]?.connect).toBe(false);
  });

  test("a reconnect after sleep does not save the server as on", async () => {
    m.addServer({ ...config, port: irc.port }, [], {}, "remembered", { savedNick: "goose", savedConnect: false });
    await until(() => connected(ID));
    // What handleSystemWake does.
    await m.connectServer(ID);
    await until(() => connected(ID));
    expect(remembered()[0]?.connect).toBe(false);
  });

  test("a typed /connect with a nick makes the server yours again: that nick is saved", async () => {
    m.addServer({ ...config, port: irc.port, nick: "evil" }, [], {}, "remembered", { savedNick: "goose", savedConnect: false });
    await until(() => connected(ID));
    m.handleInput(`/connect -notls 127.0.0.1 ${irc.port} wren`);
    await until(() => server(ID)?.nick === "wren");
    expect(remembered()[0]).toMatchObject({ nick: "wren", connect: true });
  });

  test("Enter in the link's channel joins it, and then it is saved, as after a /join", async () => {
    m.addServer({ ...config, port: irc.port, channels: ["#honk"] }, [], {}, "remembered", { savedNick: "goose", savedConnect: true });
    m.waitToJoin(ID, ["#rust"]);
    await until(() => connected(ID));
    m.handleInput("");
    await until(() => (findBuffer(server(ID), "#rust")?.users.length ?? 0) > 0);
    expect(remembered()[0]?.channels).toEqual(["#honk", "#rust"]);
  });
});

test("a server from the config is never remembered, and is not forgotten by /close", async () => {
  m.addServer({ id: "cfg", host: ID, port: irc.port, tls: false, nick: "goose", channels: ["#honk"] });
  await until(() => Boolean(findBuffer(server("cfg"), "#honk")));
  expect(remembered()).toEqual([]);
  expect(texts("cfg").some((t) => t.startsWith("honk will remember"))).toBe(false);
  m.runCommandOn("cfg", "/close");
  await until(() => server("cfg") === undefined);
  expect(notices().some((t) => t.startsWith("honk forgot"))).toBe(false);
});

test("a server added with a password is not remembered: honk would log in without it next time", async () => {
  m.addServer(
    { id: ID, host: ID, port: irc.port, tls: false, nick: "goose", channels: ["#honk"], serverPassword: "pw", allowPlaintextPassword: true },
    [],
    {},
    "new",
  );
  await until(() => connected(ID));
  expect(remembered()).toEqual([]);
  expect(texts(ID).some((t) => t.startsWith("honk will remember"))).toBe(false);
});

test("/close forgets the server's DMs too, so state.json drops them", async () => {
  await connect();
  m.runCommandOn(ID, "/query erin");
  await until(() => Boolean(findBuffer(server(ID), "erin")));
  expect(m.openDms()).toEqual({ [ID]: ["erin"] });
  m.runCommandOn(ID, "/close");
  await until(() => server(ID) === undefined);
  expect(m.openDms()).toEqual({});
  expect(m.serverIds()).toContain(ID);
});

test("Alt+W on an offline remembered server closes it for this run only: it stays remembered", async () => {
  await connect();
  m.runCommandOn(ID, "/disconnect");
  m.setActive(ID, STATUS_BUFFER);
  m.closeActive();
  await until(() => server(ID) === undefined);
  expect(remembered()).toEqual([expect.objectContaining({ id: ID, channels: ["#honk"], connect: false })]);
  expect(notices().some((t) => t.startsWith("honk forgot"))).toBe(false);
  // /connect brings it back, still remembered.
  m.handleInput(`/connect -notls 127.0.0.1 ${irc.port}`);
  await until(() => connected(ID));
  expect(remembered()).toEqual([expect.objectContaining({ id: ID, connect: true })]);
});

describe("the certificate pin of a server you added (#180)", () => {
  let secure: FakeIrcd;
  beforeEach(async () => {
    secure = await FakeIrcd.start({ network: "Wargames", tls: true });
  });
  afterEach(async () => {
    m.disconnectAll();
    await secure.stop();
  });
  const at = () => m.getSnapshot().servers.find((s) => s.config.port === secure.port);

  test("/connect -fingerprint: honk says it remembers the pin, and does after the login", async () => {
    const pin = secure.certFingerprint!;
    m.handleInput(`/connect 127.0.0.1 ${secure.port} -fingerprint ${pin}`);
    await until(() => at()?.status === "connected");
    expect(texts(at()!.id)).toContain(`Trusting the certificate ${pin} for 127.0.0.1. honk remembers it with this server once it logs in.`);
    await until(() => remembered().length === 1);
    expect(remembered()[0]).toMatchObject({ host: ID, port: secure.port, tls: true, tlsFingerprint: pin });
  });

  test("a pin from state.json connects, and /trust may still change it", async () => {
    const pin = secure.certFingerprint!;
    const config = { id: "x", host: ID, port: secure.port, tls: true, nick: "goose", channels: [], tlsFingerprint: pin };
    m.addServer(config, [], {}, "remembered");
    await until(() => connected("x"));
    const other = "6C:BA:6D:CD:E5:AB:D0:54:7F:7A:A8:64:8D:84:76:76:EC:53:1F:4A:C7:0B:76:CE:34:03:05:B8:2D:E5:F2:A2";
    m.runCommandOn("x", `/trust ${other}`);
    await until(() => texts("x").some((t) => t.startsWith(`Trusting the certificate ${other}`)));
    expect(server("x")?.config.tlsFingerprint).toBe(other);
  });

  test("on a server added with a password, which honk won't remember, /trust says to /save", async () => {
    const config = { id: "pw", host: ID, port: secure.port, tls: true, nick: "goose", channels: [], autoConnect: false, password: "pw" };
    m.addServer(config, [], {}, "new");
    const pin = secure.certFingerprint!;
    m.runCommandOn("pw", `/trust ${pin}`);
    await until(() => texts("pw").some((t) => t.startsWith("Trusting")));
    expect(texts("pw")).toContain(`Trusting the certificate ${pin} for 127.0.0.1 until honk quits.\nTo keep it, type:\n  /save`);
  });

  test("on a server you added, the certificate error names no config line", async () => {
    m.handleInput(`/connect -tls 127.0.0.1 ${secure.port}`);
    await until(() => texts(at()?.id ?? "").some((t) => t.includes("was rejected")));
    const error = texts(at()!.id).find((t) => t.includes("was rejected"))!;
    expect(error).toEndWith("then type:\n  /trust");
    expect(error).not.toContain("config");
  });

  test("on a config server, /trust lasts until honk quits", async () => {
    m.addServer({ id: "cfg", host: ID, port: secure.port, tls: true, nick: "goose", channels: [], autoConnect: false });
    const pin = secure.certFingerprint!;
    m.runCommandOn("cfg", `/trust ${pin}`);
    await until(() => connected("cfg"));
    expect(texts("cfg")).toContain(
      `Trusting the certificate ${pin} for 127.0.0.1 until honk quits.\nTo keep it, add this to the server in your config:\n  "tlsFingerprint": "${pin}"`,
    );
    expect(remembered()).toEqual([]);
  });
});
