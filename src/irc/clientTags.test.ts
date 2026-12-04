import { expect, test } from "bun:test";
import { ClientTagSender } from "./clientTags.ts";

/** A sender whose TAGMSGs go to `sent`, with their labels. */
function setup(canSend = true) {
  const sent: Record<string, string>[] = [];
  const tags = new ClientTagSender((_id, _target, t) => {
    if (canSend) sent.push(t);
    return canSend;
  });
  const label = (i: number) => sent[i]!.label!;
  return { tags, sent, label };
}

test("each TAGMSG has its own label, and its answer shows nothing, once", () => {
  const { tags, sent, label } = setup();
  tags.send("lab", "#honk", { "+typing": "active" }, () => {});
  tags.send("other", "#honk", { "+typing": "active" }, () => {});
  expect(sent.map((t) => t["+typing"])).toEqual(["active", "active"]);
  expect(label(0)).not.toBe(label(1));
  expect(tags.answered(label(0), "ACK")).toBe(true);
  expect(tags.answered(label(0), "ACK")).toBe(false);
  // A label of another part of honk, such as a request's.
  expect(tags.answered("h7", "404")).toBe(false);
});

test("a refusal (an error numeric or FAIL) runs onRefused; an ACK or an echo does not", () => {
  const { tags, label } = setup();
  const refused: string[] = [];
  for (const target of ["alice", "#quiet", "#ok", "#echo", "#fail"]) {
    tags.send("lab", target, { "+typing": "active" }, () => void refused.push(target));
  }
  tags.answered(label(0), "401");
  tags.answered(label(1), "404");
  tags.answered(label(2), "ACK");
  tags.answered(label(3), "TAGMSG");
  tags.answered(label(4), "FAIL");
  expect(refused).toEqual(["alice", "#quiet", "#fail"]);
});

test("a TAGMSG that could not go waits for no answer", () => {
  const { tags } = setup(false);
  tags.send("lab", "#honk", { "+typing": "active" }, () => {});
  expect(tags.waitsForAnswers).toBe(false);
});
