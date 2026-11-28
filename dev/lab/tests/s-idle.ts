// Session claims 19 and 20: who PINGs an idle client, and what happens when the
// client answers PING with something other than PONG. Runs for 6 minutes.
import { run, nick, sleep, Probe, type Server } from "./lib.ts";
const MIN = Number(process.env.MINUTES ?? 6);
await Promise.all([
  process.env.S20 ? Promise.resolve() : run("s19-idle-ping", "soju", async (t) => {
    const p = await Probe.open("a", "soju", t);
    await p.register("goose", { pass: "labpass", user: "goose/ergo" });
    t.note(`idle for ${MIN} minutes; PINGs are answered with PONG`);
    await Promise.race([p.done, sleep(MIN * 60000)]);
    t.note(`PINGs from soju: ${p.received.filter((l) => /^(:\S+ )?PING /.test(l)).length}`);
    p.destroy();
  }),
  ...((process.env.S20 ?? "insp-a,ergo,unreal,solanum").split(",") as Server[]).map((s) => run("s20-ping-not-pong", s, async (t) => {
    const opts = { autoPong: true };
    const p = await Probe.open("a", s, t, opts);
    await p.register(nick("np")); // PINGs before 001 (Unreal's cookie) get a PONG
    opts.autoPong = false;
    t.note(`autoPong off after 001. Each server PING is answered with "PING :notpong" (not PONG).`);
    const start = performance.now();
    let answered = 0;
    const loop = (async () => {
      for (;;) {
        const l = await p.waitFor(/^(:\S+ )?PING /, MIN * 60000);
        if (!l) return;
        answered++;
        p.send("PING :notpong");
      }
    })();
    await Promise.race([p.done, sleep(MIN * 60000), loop]);
    t.note(p.closed ? `server closed after ${((p.closedAt - start) / 1000).toFixed(1)} s` : `still open after ${MIN} min`);
    p.destroy();
  })),
]);
