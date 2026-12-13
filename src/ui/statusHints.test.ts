import { afterEach, describe, expect, test } from "bun:test";
import { applyBindings, resolveBindings } from "../keys.ts";
import { leaderHints, type StatusHintOptions, statusHints } from "./statusHints.ts";

const all = { sidebarFits: true, nicklistFits: true, canListChannels: false, pinCount: 0 };
const upgradeable = { latest: "v0.3.0", upgradeable: true };

/** The hints as the status bar prints them. */
function line(o: StatusHintOptions, room: number): string {
  return statusHints(o, room)
    .map((h) => `${h.key} ${h.label}`)
    .join("  ");
}

describe("statusHints", () => {
  test("with room, shows every hint and no update", () => {
    expect(line({ ...all, update: null }, 200)).toBe(
      "^O omnibox  ^F search  Alt+↑/↓ switch  ^X more  ^B sidebar  Alt+U users  ^C quit",
    );
  });

  test("a newer release comes first, with the command to run", () => {
    expect(line({ ...all, update: upgradeable }, 200)).toBe(
      "v0.3.0 available: honk upgrade  ^O omnibox  ^F search  Alt+↑/↓ switch  ^X more  ^B sidebar  Alt+U users  ^C quit",
    );
  });

  test("a copy honk upgrade cannot replace gets only the short label", () => {
    expect(line({ ...all, update: { latest: "v0.3.0", upgradeable: false } }, 200)).toBe(
      "v0.3.0 available  ^O omnibox  ^F search  Alt+↑/↓ switch  ^X more  ^B sidebar  Alt+U users  ^C quit",
    );
  });

  test("when space runs out, the panel keys drop before the update", () => {
    expect(line({ ...all, update: upgradeable }, 75)).toBe(
      "v0.3.0 available: honk upgrade  ^O omnibox  Alt+↑/↓ switch  ^C quit",
    );
  });

  test("when the long label does not fit, it shortens instead of going away", () => {
    expect(line({ ...all, update: upgradeable }, 40)).toBe("v0.3.0 available  ^O omnibox  ^C quit");
  });

  test("with pins, Alt+N names the keys that select one, up to Alt+9", () => {
    const pinHint = (pinCount: number) => statusHints({ ...all, pinCount, update: null }, 200).find((h) => h.key.startsWith("Alt+1"));
    expect(pinHint(0)).toBeUndefined();
    expect(pinHint(1)).toMatchObject({ key: "Alt+1", label: "pin" });
    expect(pinHint(3)).toMatchObject({ key: "Alt+1-3", label: "pins" });
    expect(pinHint(12)).toMatchObject({ key: "Alt+1-9", label: "pins" });
  });

  test("on a server with a host, Alt+L names the channel list; the panel keys drop first, then pins, the leader, search and switch", () => {
    const o = { ...all, canListChannels: true, pinCount: 3, update: null };
    const lines = [200, 111, 95, 82, 70, 56, 47, 36].map((room) => line(o, room));
    expect(lines).toEqual([
      "^O omnibox  ^F search  Alt+↑/↓ switch  Alt+1-3 pins  ^X more  ^B sidebar  Alt+U users  Alt+L channels  ^C quit",
      "^O omnibox  ^F search  Alt+↑/↓ switch  Alt+1-3 pins  ^X more  ^B sidebar  Alt+U users  ^C quit",
      "^O omnibox  ^F search  Alt+↑/↓ switch  Alt+1-3 pins  ^X more  ^B sidebar  ^C quit",
      "^O omnibox  ^F search  Alt+↑/↓ switch  Alt+1-3 pins  ^X more  ^C quit",
      "^O omnibox  ^F search  Alt+↑/↓ switch  ^X more  ^C quit",
      "^O omnibox  ^F search  Alt+↑/↓ switch  ^C quit",
      "^O omnibox  Alt+↑/↓ switch  ^C quit",
      "^O omnibox  ^C quit",
    ]);
  });

  test("in very little space, ^O omnibox and ^C quit stay longest", () => {
    expect(line({ ...all, update: upgradeable }, 22)).toBe("^O omnibox  ^C quit");
  });
});

describe("what a click on a hint does", () => {
  afterEach(() => applyBindings());

  /** Each hint as "key label: action", with "|" where the second action starts. */
  const actions = (hints: ReturnType<typeof statusHints>) =>
    hints.map(({ key, label, action, second }) => {
      const shown = second ? `${key.slice(0, second.at)}|${key.slice(second.at)}` : key;
      return `${shown} ${label}: ${action ?? "-"}${second ? ` ${second.action}` : ""}`;
    });

  test("each key hint runs its action; the pins, quit and the update run nothing", () => {
    expect(actions(statusHints({ ...all, canListChannels: true, pinCount: 3, update: upgradeable }, 300))).toEqual([
      "v0.3.0 available: honk upgrade: -",
      "^O omnibox: omnibox",
      "^F search: search",
      "Alt+↑|/↓ switch: previousBuffer nextBuffer",
      "Alt+1-3 pins: -",
      "^X more: leader",
      "^B sidebar: toggleSidebar",
      "Alt+U users: toggleUserList",
      "Alt+L channels: listChannels",
      "^C quit: -",
    ]);
  });

  test("after the leader, Esc cancels", () => {
    expect(actions(leaderHints({ ...all, pinCount: 0 }, 300))).toContain("Esc cancel: cancel");
    expect(actions(leaderHints({ ...all, pinCount: 0 }, 300))).toContain("↑|/↓ switch: previousBuffer nextBuffer");
  });

  test("switch keys other than Up and Down split at the space between them", () => {
    applyBindings(resolveBindings({ previousBuffer: ["alt+k"], nextBuffer: ["alt+j"] }));
    expect(actions(statusHints({ ...all, update: null }, 300))).toContain("Alt+K| Alt+J switch: previousBuffer nextBuffer");
  });

  test("with only one switch key, the whole hint runs it", () => {
    applyBindings(resolveBindings({ previousBuffer: [] }));
    expect(actions(statusHints({ ...all, update: null }, 300))).toContain("Alt+Down switch: nextBuffer");
  });
});
