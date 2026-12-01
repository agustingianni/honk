/**
 * A self-signed certificate for the host name "img.test", for the https tests of
 * fetchImage. Made with:
 *
 *   openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 36500 \
 *     -subj "/CN=img.test" -addext "subjectAltName=DNS:img.test"
 *
 * Only tests use it, and nothing trusts it but a test that passes it as `ca`. It is
 * kept here, not made with makeSelfSignedCert (dev/fakeircd/testing.ts), so these tests
 * do not need openssl.
 */

export const TEST_CERT = `-----BEGIN CERTIFICATE-----
MIIBcTCCARegAwIBAgIUYP88V5+015IlRndQyLYHgp36JmswCgYIKoZIzj0EAwIw
EzERMA8GA1UEAwwIaW1nLnRlc3QwIBcNMjYxMjAxMTQ1ODU1WhgPMjEyNjExMDcx
NDU4NTVaMBMxETAPBgNVBAMMCGltZy50ZXN0MFkwEwYHKoZIzj0CAQYIKoZIzj0D
AQcDQgAEibCsngnAd8GUMw3Pv1jrSOpqPOxa+2HPxnUWyF4MvFeefW6tSU4uvXB9
8BXS5WS5hEOEffu6IF/PwB9yNzDMPKNHMEUwHQYDVR0OBBYEFN5jp7nV/S5gAA7F
BVwH1mCrCkoiMA8GA1UdEwEB/wQFMAMBAf8wEwYDVR0RBAwwCoIIaW1nLnRlc3Qw
CgYIKoZIzj0EAwIDSAAwRQIgHJjastyA4hBJCujkgqDWeKmhZfs4LamPZihJIo2F
tIkCIQCY62Iu8sfE8d4/1I2AE1knZGeS1meN+8M+2dso1soblw==
-----END CERTIFICATE-----`;

export const TEST_KEY = `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgySmMTEUuRptO+ECG
yz2ytA6SkfPtoMmpMphDQnxmvSKhRANCAASJsKyeCcB3wZQzDc+/WOtI6mo87Fr7
Yc/GdRbIXgy8V559bq1JTi69cH3wFdLlZLmEQ4R9+7ogX8/AH3I3MMw8
-----END PRIVATE KEY-----`;
