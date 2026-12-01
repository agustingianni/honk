/** Helpers for tests that drive honk against a FakeIrcd. */

import { execFileSync } from "node:child_process";
import { join } from "node:path";

/** Waits until `check` passes, polling every 20ms. Throws after `timeoutMs`. */
export async function until(check: () => boolean, timeoutMs = 3000): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out");
    await Bun.sleep(20);
  }
}

/**
 * Makes a self-signed certificate for `cn`, as `cert.pem` and `key.pem` in `dir`. Needs
 * openssl. As a client certificate, FakeIrcd's SASL EXTERNAL logs in to the account `cn`.
 */
export function makeSelfSignedCert(dir: string, cn: string, extra: string[] = []): { certPath: string; keyPath: string } {
  const certPath = join(dir, "cert.pem");
  const keyPath = join(dir, "key.pem");
  execFileSync(
    "openssl",
    ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-days", "2",
      "-subj", `/CN=${cn}`, ...extra, "-keyout", keyPath, "-out", certPath],
    { stdio: "ignore" },
  );
  return { certPath, keyPath };
}
