/**
 * The rule for a certificate pin set by a command, /trust or /connect -fingerprint (#180).
 * A pin from the config never changes from a command: a new certificate can mean someone
 * is between you and the server. One a command set may: the value may have been typed
 * wrong, and that stays so after a login: a lock would block a real certificate renewal,
 * and the mismatch text says to check the value on the server first. On a server you
 * added, honk remembers the pin with the server (state.json, docs/adr/0006); on a config
 * server it lasts until honk quits, as the file is the user's.
 */

import { resolvePort } from "../connectTarget.ts";
import type { ServerConfig } from "../types.ts";
import { command } from "./messageLines.ts";

export type Pinning =
  /** The server already has this pin. */
  | { readonly kind: "same" }
  /** The server's new config, and what to tell the user. */
  | { readonly kind: "set"; readonly config: ServerConfig; readonly text: string }
  | { readonly kind: "refused"; readonly text: string };

/**
 * How a new pin is kept, by the server:
 *
 *   "remembered"  one honk remembers in state.json: the pin is saved with it
 *   "at-login"    one you added, remembered once it logs in
 *   "save"        one you added that honk won't remember (it has a password, or a link added it): /save keeps it
 *   "config"      one from the config file: only the file keeps it
 */
export type PinKeep = "remembered" | "at-login" | "save" | "config";

/** Where a server's pin stands, for pinByCommand. */
export interface PinOrigin {
  /** The pin it has came from a command, not the config file. */
  readonly fromCommand: boolean;
  readonly keep: PinKeep;
}

/**
 *   no pin, "6C:BA:..."                     -> set
 *   a pin from the config, another value    -> refused
 *   a pin a command set, another value      -> set
 *   a server without TLS                    -> refused: nothing would check the pin
 */
export function pinByCommand(config: ServerConfig, fingerprint: string, { fromCommand, keep }: PinOrigin): Pinning {
  const { host, tlsFingerprint: old } = config;
  if (!resolvePort(config).tls) {
    return { kind: "refused", text: `${host} is set to plain text, so it has no certificate to trust.` };
  }
  if (old === fingerprint) return { kind: "same" };
  if (old && !fromCommand) {
    return {
      kind: "refused",
      text:
        `Your config trusts the certificate ${old} for ${host}, and honk won't change that from a command: ` +
        "a new certificate can mean someone is between you and the server.\n" +
        'Check the fingerprint on the server itself, then change "tlsFingerprint" in your config and start honk again.',
    };
  }
  return {
    kind: "set",
    config: { ...config, tlsFingerprint: fingerprint },
    text: `Trusting the certificate ${fingerprint} for ${host}${KEPT[keep](fingerprint)}`,
  };
}

/** The end of the "Trusting ..." text, by how the pin is kept. */
const KEPT: Record<PinKeep, (fingerprint: string) => string> = {
  remembered: () => ". honk remembers it with this server.",
  "at-login": () => ". honk remembers it with this server once it logs in.",
  save: () => " until honk quits.\nTo keep it, type:" + command("/save"),
  config: (fp) => " until honk quits.\nTo keep it, add this to the server in your config:" + command(`"tlsFingerprint": "${fp}"`),
};
