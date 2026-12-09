import { expect, test } from "bun:test";
import { addBuffer, findBuffer } from "./buffers.ts";
import { STATUS_BUFFER } from "./names.ts";
import { sidebarOrder, sidebarRows } from "./sidebarRows.ts";
import { buffer, server as testServer } from "../testFixtures.ts";

/** lab: *status, #bun (pinned), #rust (3 unread), #zig, erin (active). */
function lab() {
  const server = testServer("lab");
  for (const name of [STATUS_BUFFER, "#bun", "#rust", "#zig", "erin"]) addBuffer(server, buffer(name));
  findBuffer(server, "#rust")!.unread = 3;
  return server;
}
const pins = [{ serverId: "lab", buffer: "#bun" }];
const active = { serverId: "lab", buffer: "erin" };
const order = (hideRead: boolean) => sidebarOrder(sidebarRows([lab()], pins, active, hideRead)).map((b) => b.buffer);

test("the sidebar's order is the Pinned section, then each server's group without its pins", () => {
  expect(order(false)).toEqual(["#bun", STATUS_BUFFER, "#rust", "#zig", "erin"]);
});

test("Show Only Pinned and Unread keeps the pins, the unread and the active Buffer, and counts the rest", () => {
  expect(order(true)).toEqual(["#bun", "#rust", "erin"]);
  expect(sidebarRows([lab()], pins, active, true).hidden).toBe(2);
});
