// Claim 5: SASL PLAIN with a UTF-8 password on ergo, and the same password
// encoded as Latin-1 (what btoa() does in irc-client-ts).
import { run, client, Probe, sleep, nick } from "./lib.ts";

async function sasl(t: any, name: string, user: string, payload: Buffer, label: string) {
  const p = await Probe.open(name, "ergo", t);
  t.note(`${name}: ${label}; payload bytes: ${payload.toString("hex")}`);
  p.send("CAP LS 302");
  p.send(`NICK ${nick("sx")}`);
  p.send("USER sx 0 * :x");
  await p.waitFor(/ CAP \S+ LS (?!\*)/);
  p.send("CAP REQ :sasl");
  await p.waitFor(/ ACK /);
  p.send("AUTHENTICATE PLAIN");
  await p.waitFor(/AUTHENTICATE \+/);
  p.send(`AUTHENTICATE ${payload.toString("base64")}`);
  await p.waitFor(/ (903|904|905|906|907|908) /);
  await sleep(200);
  p.destroy();
}

await run("05-sasl-utf8", "ergo", async (t) => {
  const pw1 = "pässwörd-日本";
  const pw2 = "pässwörd";
  const a1 = nick("utf"), a2 = nick("lat");
  for (const [acct, pw] of [[a1, pw1], [a2, pw2]] as const) {
    const p = await client(t, "reg", "ergo", acct);
    p.send(`PRIVMSG NickServ :REGISTER ${pw}`);
    await p.waitFor(/NickServ.*(registered|already|fail)/i);
    p.close("done");
    await p.done;
  }
  const z = Buffer.from([0]);
  await sasl(t, "a", a1, Buffer.concat([Buffer.from(a1), z, Buffer.from(a1), z, Buffer.from(pw1, "utf8")]), `${a1} with "${pw1}" as UTF-8`);
  await sasl(t, "b", a2, Buffer.concat([Buffer.from(a2), z, Buffer.from(a2), z, Buffer.from(pw2, "utf8")]), `${a2} with "${pw2}" as UTF-8`);
  await sasl(t, "c", a2, Buffer.concat([Buffer.from(a2), z, Buffer.from(a2), z, Buffer.from(pw2, "latin1")]), `${a2} with "${pw2}" as Latin-1 (btoa)`);
  let thrown = "";
  try { btoa(`${a1}\0${a1}\0${pw1}`); } catch (e) { thrown = String(e); }
  t.note(`btoa() of the "${pw1}" payload in Bun: ${thrown || "no error"}`);
});
