import { describe, expect, test } from "bun:test";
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
      "^K omnibox  ^B sidebar  Alt+U users  Alt+↑/↓ switch  ^C quit",
    );
  });

  test("a newer release comes first, with the command to run", () => {
    expect(line({ ...all, update: upgradeable }, 200)).toBe(
      "v0.3.0 available: honk upgrade  ^K omnibox  ^B sidebar  Alt+U users  Alt+↑/↓ switch  ^C quit",
    );
  });

  test("a copy honk upgrade cannot replace gets only the short label", () => {
    expect(line({ ...all, update: { latest: "v0.3.0", upgradeable: false } }, 200)).toBe(
      "v0.3.0 available  ^K omnibox  ^B sidebar  Alt+U users  Alt+↑/↓ switch  ^C quit",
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
      "^K omnibox  ^B sidebar  Alt+U users  Alt+↑/↓ switch  Alt+1-3 pins  ^C quit",
    );
  });

  test("the pin keys drop first when space runs out", () => {
    expect(line({ ...all, pinCount: 3, update: null }, 62)).toBe(
      "^K omnibox  ^B sidebar  Alt+U users  Alt+↑/↓ switch  ^C quit",
    );
  });

  test("on a server with a host, Alt+L names the channel list; it drops right after the pins", () => {
    const o = { ...all, canListChannels: true, pinCount: 3, update: null };
    expect(line(o, 200)).toBe(
      "^K omnibox  ^B sidebar  Alt+U users  Alt+L channels  Alt+↑/↓ switch  Alt+1-3 pins  ^C quit",
    );
    expect(line(o, 78)).toBe("^K omnibox  ^B sidebar  Alt+U users  Alt+L channels  Alt+↑/↓ switch  ^C quit");
    expect(line(o, 70)).toBe("^K omnibox  ^B sidebar  Alt+U users  Alt+↑/↓ switch  ^C quit");
  });

  test("in very little space, ^K omnibox and ^C quit stay longest", () => {
    expect(line({ ...all, update: upgradeable }, 22)).toBe("^K omnibox  ^C quit");
  });
});
