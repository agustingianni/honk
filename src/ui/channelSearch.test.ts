import { describe, expect, test } from "bun:test";
import type { ChannelEntry } from "../irc/channelList.ts";
import { channelListHeader, searchChannels } from "./channelSearch.ts";
import { glyphs } from "./glyphs.ts";

const ch = (name: string, users: number, topic = ""): ChannelEntry => ({ name, users, topic });
const names = (query: string, list: ChannelEntry[]) => searchChannels(query, list).map((r) => r.channel.name);

const LIST = [
  ch("#gentoo-rust", 70, "Rust on Gentoo"),
  ch("##rust", 1051, "Rust language | https://rust-lang.org"),
  ch("#python", 900, "Python, with some rust bindings talk"),
  ch("#debian-rust", 182, "Debian Rust packaging"),
  ch("#rustdesk", 30),
  ch("#go", 400, "trust no one"),
];

test("with no words: every channel, more users first", () => {
  expect(names("", LIST)).toEqual(["##rust", "#python", "#go", "#debian-rust", "#gentoo-rust", "#rustdesk"]);
});

test("name matches first, best match first, then more users; topic matches after them", () => {
  // The four names match "rust" equally well (right after "#" or "-"), so users decide.
  expect(names("rust", LIST)).toEqual([
    "##rust",
    "#debian-rust",
    "#gentoo-rust",
    "#rustdesk",
    "#python",
    "#go",
  ]);
  // "rsk" fits "#rustdesk" only.
  expect(names("rsk", LIST)).toEqual(["#rustdesk"]);
});

test("topic matches need 2 or more characters and the exact text, ignoring case", () => {
  expect(names("r", [ch("#a", 5, "rust"), ch("#rb", 1)])).toEqual(["#rb"]);
  expect(names("RU", [ch("#a", 5, "Rust"), ch("#b", 9, "r u s t")])).toEqual(["#a"]);
});

test("a topic matches when it holds every word, in any order", () => {
  const list = [ch("#a", 5, "Bindings for Rust and C"), ch("#b", 9, "rust only"), ch("#c", 1, "rust bindings")];
  expect(names("rust bindings", list)).toEqual(["#a", "#c"]);
});

test("name matches carry the matched positions, for highlighting", () => {
  const [first] = searchChannels("rst", [ch("#rust", 3)]);
  expect(first?.highlights).toEqual([1, 3, 4]);
  const [topicOnly] = searchChannels("packaging", [ch("#debian", 3, "packaging")]);
  expect(topicOnly?.highlights).toEqual([]);
});

test("at most 200 rows", () => {
  const many = Array.from({ length: 500 }, (_, i) => ch(`#c${i}`, i));
  expect(searchChannels("", many)).toHaveLength(200);
  expect(searchChannels("c", many)).toHaveLength(200);
});

describe("channelListHeader", () => {
  const base = { channels: [ch("#a", 3), ch("#b", 4)], state: "idle", received: 0, includeSmall: false } as const;
  const NOW = 10 * 3_600_000;

  test("before the first list: the count so far", () => {
    expect(channelListHeader("libera", undefined, NOW)).toBe("Channels on libera");
    expect(channelListHeader("libera", { ...base, channels: [], state: "loading", received: 1834 }, NOW)).toBe(
      `Channels on libera   1,834${glyphs.ellipsis}`,
    );
  });

  test("a list: its size and age, and whether a new one loads", () => {
    const list = { ...base, updatedAt: NOW - 30_000 };
    expect(channelListHeader("libera", list, NOW)).toBe("Channels on libera   2   updated just now");
    expect(channelListHeader("libera", { ...list, updatedAt: NOW - 3 * 60_000 }, NOW)).toBe(
      "Channels on libera   2   updated 3 min ago",
    );
    expect(channelListHeader("libera", { ...list, updatedAt: NOW - 2 * 3_600_000 }, NOW)).toBe(
      "Channels on libera   2   updated 2 h ago",
    );
    expect(channelListHeader("libera", { ...list, updatedAt: NOW - 23 * 3_600_000 }, NOW)).toBe(
      "Channels on libera   2   updated 23 h ago",
    );
    // A list saved by an earlier run (#301) can be up to 7 days old.
    expect(channelListHeader("libera", { ...list, updatedAt: NOW - 6 * 24 * 3_600_000 - 5 * 3_600_000 }, NOW)).toBe(
      "Channels on libera   2   updated 6 d ago",
    );
    expect(channelListHeader("libera", { ...list, state: "loading" }, NOW)).toBe(
      `Channels on libera   2   updated just now   refreshing${glyphs.ellipsis}`,
    );
    expect(channelListHeader("libera", { ...list, includeSmall: true }, NOW)).toBe(
      "Channels on libera   2   updated just now   + small ones",
    );
  });
});
