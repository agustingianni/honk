/**
 * The rule for a certificate pin set by a command, /trust or /connect -fingerprint (#180).
 * A pin from the config never changes from a command: a new certificate can mean someone
 * is between you and the server. One a command set may: the value may have been typed
 * wrong. The pin lasts until honk quits; the config file is the user's.
 */

import { resolvePort } from "../connectTarget.ts";
import type { ServerConfig } from "../types.ts";

export type Pinning =
  /** The server already has this pin. */
  | { readonly kind: "same" }
  /** The server's new config, and what to tell the user. */
  | { readonly kind: "set"; readonly config: ServerConfig; readonly text: string }
  | { readonly kind: "refused"; readonly text: string };

/**
 *   no pin, "6C:BA:..."                     -> set
 *   a pin from the config, another value    -> refused
 *   a pin a command set, another value      -> set
 *   a server without TLS                    -> refused: nothing would check the pin
 */
export function pinByCommand(config: ServerConfig, fromCommand: boolean, fingerprint: string): Pinning {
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
        'a new certificate can mean someone is between you and the server. Check the fingerprint on the server itself, then change "tlsFingerprint" in your config and start honk again.',
    };
  }
  return {
    kind: "set",
    config: { ...config, tlsFingerprint: fingerprint },
    text: `Trusting the certificate ${fingerprint} for ${host} until honk quits. To keep it, type /save, or add "tlsFingerprint": "${fingerprint}" to this server in your config.`,
  };
}
