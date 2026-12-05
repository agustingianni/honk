import { describe, expect, test } from "bun:test";
import { applyBindings, resolveBindings } from "../keys.ts";
import { type StatusHintOptions, statusHints } from "./statusHints.ts";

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
      "^K omnibox  ^F search  Alt+↑/↓ switch  ^X more  ^B sidebar  Alt+U users  ^C quit",
    );
  });

  test("a newer release comes first, with the command to run", () => {
    expect(line({ ...all, update: upgradeable }, 200)).toBe(
      "v0.3.0 available: honk upgrade  ^K omnibox  ^F search  Alt+↑/↓ switch  ^X more  ^B sidebar  Alt+U users  ^C quit",
    );
  });

  test("a copy honk upgrade cannot replace gets only the short label", () => {
    expect(line({ ...all, update: { latest: "v0.3.0", upgradeable: false } }, 200)).toBe(
      "v0.3.0 available  ^K omnibox  ^F search  Alt+↑/↓ switch  ^X more  ^B sidebar  Alt+U users  ^C quit",
    );
  });

  test("when space runs out, the panel keys drop before the update", () => {
    expect(line({ ...all, update: upgradeable }, 75)).toBe(
      "v0.3.0 available: honk upgrade  ^K omnibox  Alt+↑/↓ switch  ^C quit",
    );
  });

  test("when the long label does not fit, it shortens instead of going away", () => {
    expect(line({ ...all, update: upgradeable }, 40)).toBe("v0.3.0 available  ^K omnibox  ^C quit");
  });

  test("with pins, Alt+N names the keys that select one, up to Alt+9", () => {
    const pinHint = (pinCount: number) => statusHints({ ...all, pinCount, update: null }, 200).find((h) => h.key.startsWith("Alt+1"));
    expect(pinHint(0)).toBeUndefined();
    expect(pinHint(1)).toMatchObject({ key: "Alt+1", label: "pin" });
    expect(pinHint(3)).toMatchObject({ key: "Alt+1-3", label: "pins" });
    expect(pinHint(12)).toMatchObject({ key: "Alt+1-9", label: "pins" });
    expect(line({ ...all, pinCount: 3, update: null }, 200)).toBe(
      "^K omnibox  ^F search  Alt+↑/↓ switch  Alt+1-3 pins  ^X more  ^B sidebar  Alt+U users  ^C quit",
    );
  });

  test("on a server with a host, Alt+L names the channel list", () => {
    expect(line({ ...all, canListChannels: true, update: null }, 200)).toContain("Alt+L channels");
  });

  test("when space runs out, the panel keys drop first, then pins, the leader, search and switch", () => {
    const o = { ...all, canListChannels: true, pinCount: 3, update: null };
    const lines = [111, 95, 82, 70, 56, 47, 36].map((room) => line(o, room));
    expect(lines).toEqual([
      "^K omnibox  ^F search  Alt+↑/↓ switch  Alt+1-3 pins  ^X more  ^B sidebar  Alt+U users  ^C quit",
      "^K omnibox  ^F search  Alt+↑/↓ switch  Alt+1-3 pins  ^X more  ^B sidebar  ^C quit",
      "^K omnibox  ^F search  Alt+↑/↓ switch  Alt+1-3 pins  ^X more  ^C quit",
      "^K omnibox  ^F search  Alt+↑/↓ switch  ^X more  ^C quit",
      "^K omnibox  ^F search  Alt+↑/↓ switch  ^C quit",
      "^K omnibox  Alt+↑/↓ switch  ^C quit",
      "^K omnibox  ^C quit",
    ]);
  });

  test("with no leader key bound, there is no ^X more", () => {
    applyBindings(resolveBindings({ leader: [] }));
    try {
      expect(line({ ...all, update: null }, 200)).not.toContain("more");
    } finally {
      applyBindings();
    }
  });

  test("in very little space, ^K omnibox and ^C quit stay longest", () => {
    expect(line({ ...all, update: upgradeable }, 22)).toBe("^K omnibox  ^C quit");
  });
});
