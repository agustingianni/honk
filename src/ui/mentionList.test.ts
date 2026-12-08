import { describe, expect, test } from "bun:test";
import type { MentionList, MentionRow } from "../irc/mentions.ts";
import { mentionView, READ_DIVIDER_ID } from "./mentionList.ts";

const NOW = new Date(2026, 11, 8, 15, 0);
const at = (h: number, m: number) => new Date(2026, 11, 8, h, m).getTime();

const row = (r: Partial<MentionRow> & Pick<MentionRow, "id" | "buffer" | "nick" | "text">): MentionRow => ({
  serverId: "libera",
  kind: "channel",
  lineKind: "message",
  time: at(14, 2),
  unread: true,
  ...r,
});

const LIST: MentionList = {
  rows: [
    row({ id: "a", buffer: "#rust", nick: "alice", text: "goose, did the borrow fix land?" }),
    row({ id: "b", buffer: "#honk", nick: "bob", text: "goose ping", time: at(13, 40) }),
    row({ id: "d", buffer: "dave", nick: "dave", text: "are you around?", kind: "dm", count: 4, time: at(9, 15) }),
    row({ id: "c", buffer: "#rust", nick: "carol", text: "thanks goose", unread: false, time: at(8, 0) }),
    row({ id: "k", buffer: "#ops", nick: "bob", text: "bob kicked you from #ops (spam)", lineKind: "kick", unread: false, time: at(7, 0) }),
  ],
};

const labels = (query: string, list = LIST) =>
  mentionView(list, query, NOW, () => undefined, () => {}).items.map((i) => i.label);

describe("mentionView", () => {
  test("unread rows, a divider, then read rows; a DM shows its count, a kick only its text", () => {
    expect(labels("")).toEqual([
      "14:02  #rust  alice: goose, did the borrow fix land?",
      "13:40  #honk  bob: goose ping",
      "09:15  dave  (4) are you around?",
      "──── read ────",
      "08:00  #rust  carol: thanks goose",
      "07:00  #ops  bob kicked you from #ops (spam)",
    ]);
    expect(mentionView(LIST, "", NOW, () => undefined, () => {}).header).toEqual(["Mentions (3 unread)"]);
  });

  test("typing filters by Buffer, nick and text: 'rust ali' keeps alice's Mention in #rust", () => {
    expect(labels("rust ali")).toEqual(["14:02  #rust  alice: goose, did the borrow fix land?"]);
  });

  test("the time is not matched: '13' finds no row by its time 13:40", () => {
    expect(labels("13")).toEqual([]);
  });

  test("with only read rows left, there is no divider", () => {
    expect(labels("thanks")).toEqual(["08:00  #rust  carol: thanks goose"]);
  });

  test("the divider does nothing, and Enter on a row opens that row", () => {
    const opened: string[] = [];
    const { items } = mentionView(LIST, "", NOW, () => undefined, (r) => opened.push(r.id));
    const divider = items.find((i) => i.id === READ_DIVIDER_ID)!;
    expect(divider.divider).toBe(true);
    divider.onSelect();
    items[2]!.onSelect();
    expect(opened).toEqual(["d"]);
  });

  test("the Server's name shows on each row when there is more than one Server; the note goes in the header", () => {
    const view = mentionView({ ...LIST, note: "older mentions need the Log" }, "", NOW, (id) => id, () => {});
    expect(view.items[0]!.detail).toBe("libera");
    expect(view.header).toEqual(["Mentions (3 unread)", "older mentions need the Log"]);
  });
});
