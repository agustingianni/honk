// Claim 11 (and batches 8, 9, 12, 13): CHATHISTORY on ergo, soju, unreal.
import { run, client, nick, chan, sleep, type Server } from "./lib.ts";
const CAPS = ["batch", "server-time", "message-tags", "draft/chathistory", "labeled-response", "echo-message", "draft/multiline", "draft/event-playback"];
const only = process.env.ONLY?.split(",");
await Promise.all((["ergo", "soju", "unreal"] as Server[]).filter((s) => !only || only.includes(s)).map((s) => run("11-chathistory", s, async (t) => {
  const p = await client(t, "a", s, s === "soju" ? "goose" : nick("ch"), { caps: CAPS });
  const ch = chan("hist");
  p.send(`JOIN ${ch}`);
  await p.waitFor(/ 366 /);
  if (s === "unreal") {
    t.note("--- UnrealIRCd keeps history only for channels with mode +H");
    p.send(`MODE ${ch} +H 100:1d`);
    await p.waitFor(/ MODE /);
  }
  if (s === "ergo") {
    t.note("--- one multiline message first (for batches claim 13)");
    p.send(`BATCH +ml1 draft/multiline ${ch}`);
    p.send(`@batch=ml1 PRIVMSG ${ch} :multiline part one`);
    p.send(`@batch=ml1 PRIVMSG ${ch} :multiline part two`);
    p.send("BATCH -ml1");
    await p.waitFor(/BATCH -/);
  }
  const ids: { msgid: string; time: string }[] = [];
  for (let i = 0; i < 10; i++) {
    p.send(`PRIVMSG ${ch} :history line ${i} 😀`);
    const echo = await p.waitFor((l) => l.includes(`history line ${i} `), 30000);
    const msgid = /msgid=([^;\s]+)/.exec(echo ?? "")?.[1] ?? "";
    const time = /time=([^;\s]+)/.exec(echo ?? "")?.[1] ?? "";
    ids.push({ msgid, time });
  }
  await sleep(1000);
  const q = async (line: string, ms = 8000) => {
    p.send(line);
    await p.waitFor((l) => /^(@\S+ )?:\S+ BATCH -|FAIL CHATHISTORY| 421 | 461 /.test(l), ms);
    await sleep(500);
  };
  await q(`CHATHISTORY LATEST ${ch} * 5`);
  await q(`CHATHISTORY BEFORE ${ch} msgid=${ids[7]!.msgid} 3`);
  await q(`CHATHISTORY BEFORE ${ch} timestamp=${ids[7]!.time} 3`);
  await q(`CHATHISTORY AFTER ${ch} msgid=${ids[2]!.msgid} 2`);
  await q(`CHATHISTORY BETWEEN ${ch} timestamp=${ids[1]!.time} timestamp=${ids[5]!.time} 10`);
  await q(`CHATHISTORY AROUND ${ch} msgid=${ids[5]!.msgid} 3`);
  await q(`@label=L1 CHATHISTORY LATEST ${ch} * 3`);
  await q(`CHATHISTORY LATEST ${ch} * 2000`);
  await q(`CHATHISTORY LATEST ${ch} * 0`);
  await q(`CHATHISTORY TARGETS timestamp=2020-01-01T00:00:00.000Z timestamp=2030-01-01T00:00:00.000Z 10`);
  p.destroy();
})));
