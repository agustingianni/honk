/**
 * The TLS certificate errors the protocol layer knows, the certificate pin (#180), and
 * honk's own TLS error codes. No imports, so the config parser and the wording in
 * replies.ts can use it without loading the transport.
 */

/** honk's own code: the certificate does not match the server's "tlsFingerprint". */
export const PIN_MISMATCH = "ERR_TLS_CERT_PIN_MISMATCH";

/**
 * honk's own code: the connect timed out after the server took the TCP connection but
 * before the TLS handshake ended (#321). A host that is down never takes the
 * connection, so its timeout has no code.
 */
export const TLS_HANDSHAKE_TIMEOUT = "ERR_TLS_HANDSHAKE_TIMEOUT";

/**
 * honk's own code: an "https://" proxy sent a certificate the system does not trust
 * (#541). Not in CERT_ERRORS: it is the proxy's, never the IRC server's, so /trust and
 * the pin are no fix. It stops the reconnects too.
 */
export const PROXY_CERT_REJECTED = "ERR_TLS_PROXY_CERT_REJECTED";

/**
 * The errors of a certificate nobody vouches for, as a bouncer's own one. For these
 * honk offers a pin. Not for an expired, revoked or wrong-name certificate from a
 * trusted authority: something is wrong there, and a pin would hide it.
 */
const PINNABLE = [
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "UNABLE_TO_GET_ISSUER_CERT",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
] as const;

/**
 * Certificates that are built wrong, as BoringSSL reports them: only whoever runs the
 * server can fix one. certCodes.test.ts makes the first three. The others were not seen:
 * openssl 4 makes no v1 certificate, and BoringSSL reports a CA:FALSE issuer as
 * INVALID_PURPOSE, not INVALID_CA; a broken key or date needs a hand-made DER file. Bun
 * ignores openssl's trust marks, so it never reports CERT_UNTRUSTED or CERT_REJECTED,
 * and it quotes odd names itself, so never ERR_TLS_CERT_ALTNAME_FORMAT.
 */
const BUILT_WRONG = [
  "INVALID_PURPOSE",
  "PATH_LENGTH_EXCEEDED",
  "CERT_SIGNATURE_FAILURE",
  "INVALID_CA",
  "CERT_CHAIN_TOO_LONG",
  "UNABLE_TO_DECRYPT_CERT_SIGNATURE",
  "UNABLE_TO_DECODE_ISSUER_PUBLIC_KEY",
  "ERROR_IN_CERT_NOT_BEFORE_FIELD",
  "ERROR_IN_CERT_NOT_AFTER_FIELD",
] as const;

/** Certificate problems, which a retry won't fix: honk stops reconnecting after one. */
export const CERT_ERRORS = [
  ...PINNABLE,
  "CERT_HAS_EXPIRED",
  "CERT_NOT_YET_VALID",
  "ERR_TLS_CERT_ALTNAME_INVALID",
  "CERT_REVOKED",
  ...BUILT_WRONG,
  PIN_MISMATCH,
] as const;

export type CertError = (typeof CERT_ERRORS)[number];

const CERT_ERROR_SET: ReadonlySet<string> = new Set(CERT_ERRORS);
const PINNABLE_SET: ReadonlySet<string> = new Set(PINNABLE);
const BUILT_WRONG_SET: ReadonlySet<string> = new Set(BUILT_WRONG);

export function isCertErrorCode(code: string): code is CertError {
  return CERT_ERROR_SET.has(code);
}

export function isPinnable(code: string): boolean {
  return PINNABLE_SET.has(code);
}

export function isBuiltWrong(code: string): boolean {
  return BUILT_WRONG_SET.has(code);
}

/** How a fingerprint looks, for error texts: "abc is not ${FINGERPRINT_EXAMPLE}". */
export const FINGERPRINT_EXAMPLE = 'a SHA-256 fingerprint, such as "6C:BA:6D:...:F2:A2" (64 hex digits)';

/**
 * A SHA-256 certificate fingerprint in the form Bun's `fingerprint256` and openssl print,
 * or undefined if `value` is not one. Colons, spaces and case do not matter:
 *
 *   "6cba6d...f2a2" (64 hex digits) -> "6C:BA:6D:...:F2:A2"
 */
export function parseFingerprint(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const hex = value.replace(/[:\s]/g, "").toUpperCase();
  if (!/^[0-9A-F]{64}$/.test(hex)) return undefined;
  return hex.match(/../g)!.join(":");
}
