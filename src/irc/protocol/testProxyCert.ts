/**
 * A self-signed certificate for localhost and 127.0.0.1, for the tests of an
 * "https://" proxy (#541). Made with:
 *
 *   openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 36500 \
 *     -subj "/CN=localhost" -addext "subjectAltName=DNS:localhost,IP:127.0.0.1"
 *
 * Nothing trusts it until a test calls trustForTest. It is kept here, as
 * src/images/testCert.ts is, so most of these tests do not need openssl.
 */

import { onTestFinished } from "bun:test";
import tls from "node:tls";

export const TEST_PROXY_CERT = `-----BEGIN CERTIFICATE-----
MIIBejCCASCgAwIBAgIUTcWyNP+XSltsKe3UXj7MLiD6OV0wCgYIKoZIzj0EAwIw
FDESMBAGA1UEAwwJbG9jYWxob3N0MCAXDTI2MTIwNDEyNTkyNFoYDzIxMjYxMTEw
MTI1OTI0WjAUMRIwEAYDVQQDDAlsb2NhbGhvc3QwWTATBgcqhkjOPQIBBggqhkjO
PQMBBwNCAAQptsgOScMsRKtOm8IuaMOIog8q40GnKG+hbUgEH8WC03uD8Ks3QWbA
mugjALMOwu9CWVoD/mg0LPxbi0eQ81mao04wTDAdBgNVHQ4EFgQUq8rXp6pP0ZiO
J8WjZiacLeegQmwwDwYDVR0TAQH/BAUwAwEB/zAaBgNVHREEEzARgglsb2NhbGhv
c3SHBH8AAAEwCgYIKoZIzj0EAwIDSAAwRQIhAPoiMDlFkfyOXxPPPuO+BV4Yw39+
+8qKbK37mFWlX6/CAiBjZLN8BQNWlS9D+GMWjijo6JrQdAz8Qatqt/Ke0HIOMw==
-----END CERTIFICATE-----
`;

export const TEST_PROXY_KEY = `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgLmVGPAUBRxdpzINA
0LsLWl1WanArYrllZBXGBKwx2LKhRANCAAQptsgOScMsRKtOm8IuaMOIog8q40Gn
KG+hbUgEH8WC03uD8Ks3QWbAmugjALMOwu9CWVoD/mg0LPxbi0eQ81ma
-----END PRIVATE KEY-----
`;

/**
 * Adds `cert` to the CAs this process trusts until the current test ends, as
 * NODE_EXTRA_CA_CERTS would at start.
 */
export function trustForTest(cert: string): void {
  const before = tls.getCACertificates("default");
  tls.setDefaultCACertificates([...before, cert]);
  onTestFinished(() => tls.setDefaultCACertificates(before));
}
