/**
 * SASL mechanisms behind one small interface, so SCRAM can be added later. honk's
 * config names the method (`authMethod`): "sasl" is PLAIN, "saslExternal" is EXTERNAL
 * with the TLS client certificate.
 */

export interface Mechanism {
  readonly name: string;
  /** The answer to one server challenge (empty for "AUTHENTICATE +"). */
  respond(challenge: Uint8Array): Uint8Array;
}

const utf8 = new TextEncoder();

/**
 * RFC 4616: authzid NUL authcid NUL password, in UTF-8 (#159; btoa throws on it). The
 * authzid is empty, as honk sends it today, so the server takes the account itself.
 */
export function plain(account: string, password: string): Mechanism {
  return { name: "PLAIN", respond: () => utf8.encode(`\0${account}\0${password}`) };
}

/** The certificate is on the TLS socket, so the payload is empty. */
export function external(): Mechanism {
  return { name: "EXTERNAL", respond: () => new Uint8Array(0) };
}

/**
 * The AUTHENTICATE lines for one payload: base64 in chunks of 400. An empty payload,
 * or a last chunk of exactly 400, is followed by "AUTHENTICATE +".
 */
export function authenticateLines(payload: Uint8Array): string[] {
  const b64 = Buffer.from(payload).toString("base64");
  const out: string[] = [];
  for (let i = 0; i < b64.length; i += 400) out.push(`AUTHENTICATE ${b64.slice(i, i + 400)}`);
  if (b64.length % 400 === 0) out.push("AUTHENTICATE +");
  return out;
}
