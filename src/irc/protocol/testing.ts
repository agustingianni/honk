/**
 * For tests: a Stream with Requests on it, and a way to feed it server lines.
 *
 *   const { req, sent, feed } = requestRig(true);
 *   const p = req.request("CHATHISTORY", ["LATEST", "#c", "*", "10"]);
 *   feed(`@label=${label(sent[0])} :srv BATCH +b chathistory #c`, ...);
 */

import { fakeClock } from "../../fakeClock.ts";
import { parseMessage } from "./message.ts";
import { Requests } from "./requests.ts";
import { Stream } from "./stream.ts";
import type { Link } from "./transport.ts";

/** Parses each line and hands it to `stream`, as the session does. */
export function feeder(stream: Stream): (...lines: string[]) => void {
  return (...lines) => {
    for (const l of lines) {
      const m = parseMessage(l);
      if (m) stream.receive(m);
    }
  };
}

/** A Stream whose listener bugs throw, with Requests listening. Each line is sent at once. */
export function requestRig(labels: boolean) {
  // In 2026, as the tests' time tags: a tag far ahead of the clock would get its time.
  const clock = fakeClock(Date.UTC(2026, 10, 28, 12));
  const sent: string[] = [];
  const stream = new Stream(clock.now, (e) => {
    throw e;
  });
  const req: Requests = new Requests(
    (l) => {
      sent.push(l);
      req.sent(l); // the line left at once: its timeout starts
    },
    clock,
    () => labels,
  );
  stream.listen(req.onIncoming);
  return { clock, sent, stream, req, feed: feeder(stream) };
}

/** Reads from `link` until the text has `want`, or 3 s pass. */
export async function readUntil(link: Link, want: string): Promise<string> {
  let got = "";
  const deadline = Bun.sleep(3000).then(() => "timeout" as const);
  const it = link.chunks()[Symbol.asyncIterator]();
  while (!got.includes(want)) {
    const r = await Promise.race([it.next(), deadline]);
    if (r === "timeout" || r.done) break;
    got += Buffer.from(r.value).toString();
  }
  return got;
}
