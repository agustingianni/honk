// Session claims 23 and 27: soju with its upstream (ergo) down, then up again.
// Stops the ergo container for a while; history in ergo memory is lost.
import { run, sleep, Probe } from "./lib.ts";
const sh = (...a: string[]) => Bun.spawnSync(["docker", "compose", ...a], { cwd: new URL("..", import.meta.url).pathname });
await run("s27-soju-upstream-down", "soju", async (t) => {
  sh("stop", "ergo");
  t.note("ergo stopped");
  await sleep(3000);
  const p = await Probe.open("a", "soju", t);
  p.send("CAP LS 302");
  p.send("PASS labpass");
  p.send("NICK goose");
  p.send("USER goose/ergo 0 * :x");
  await p.waitFor(/ CAP \S+ LS (?!\*)/);
  p.send("CAP REQ :server-time batch message-tags draft/extended-isupport");
  await p.waitFor(/ ACK | NAK /);
  p.send("CAP END");
  await p.waitFor(/ 422 | 376 /, 10000);
  await sleep(2000);
  sh("start", "ergo");
  t.note("ergo started again; waiting up to 90 s for soju to reconnect");
  await p.waitFor(/ 005 .*NETWORK|BOUNCER_NETID/, 90000);
  await sleep(3000);
  p.destroy();
});
