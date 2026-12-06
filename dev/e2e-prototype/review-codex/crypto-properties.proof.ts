// @ts-nocheck -- PROTOTYPE review proof, copied as it ran
import { expect, test } from "bun:test";
import {
  deriveKeys, newKeyPair, open, seal,
} from "/Users/goose/workspace/honk-e2e-proto/src/irc/secureDm.prototype.ts";

test("the authenticated envelope binds its bytes, direction, key and session", async () => {
  const sid = "property0001";
  const a = await newKeyPair();
  const b = await newKeyPair();
  const sender = await deriveKeys(sid, a.priv, a.pub, b.pub, b.pub);
  const receiver = await deriveKeys(sid, b.priv, a.pub, b.pub, a.pub);
  const body = "an ordinary Unicode message ✓";
  const envelope = await seal(sender.a2b, sid, "a2b", 7n, "message", body);
  expect(await open(receiver.a2b, sid, "a2b", envelope)).toEqual({
    counter: 7n, kind: "message", text: body,
  });
  expect(await open(receiver.b2a, sid, "a2b", envelope)).toBeUndefined();
  expect(await open(receiver.a2b, sid, "b2a", envelope)).toBeUndefined();
  expect(await open(receiver.a2b, "property0002", "a2b", envelope)).toBeUndefined();
  // The stored counter, encrypted body and final tag must all be authenticated.
  for (const position of [0, 8, envelope.length - 1]) {
    const changed = envelope.slice();
    changed[position] = changed[position]! ^ 1;
    expect(await open(receiver.a2b, sid, "a2b", changed)).toBeUndefined();
  }
  expect(sender.a2b.extractable).toBe(false);
  expect(a.priv.extractable).toBe(false);
});
