#!/bin/sh
# Makes the lab's throwaway TLS files in certs/ (gitignored). Run it once
# before the first `docker compose up`. It keeps files that already exist;
# pass --force to make new ones.
#
#   certs/cert.pem, certs/key.pem              server cert for every TLS port:
#                                              CN=localhost, SAN DNS:localhost, IP:127.0.0.1
#   certs/noip-cert.pem, certs/noip-key.pem    the same without the IP SAN (tests/s26-tls-ip.ts)
#   certs/client/cert.pem, certs/client/key.pem  client cert for SASL EXTERNAL (EC P-256)
#
# The certs are self-signed and valid for 10 years. Their keys are not secret:
# they protect nothing but this lab on 127.0.0.1.
set -eu
cd "$(dirname "$0")"

if [ "${1:-}" = "--force" ]; then
  rm -rf certs
fi
mkdir -p certs/client

server_cert() { # cert key subjectAltName
  [ -f "$1" ] && return
  openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -subj /CN=localhost \
    -addext "subjectAltName=$3" -keyout "$2" -out "$1" 2>/dev/null
  # The servers run as other users inside their containers and must read the key.
  chmod 644 "$1" "$2"
  echo "made $1"
}

server_cert certs/cert.pem certs/key.pem "DNS:localhost,IP:127.0.0.1"
server_cert certs/noip-cert.pem certs/noip-key.pem "DNS:localhost"

if [ ! -f certs/client/cert.pem ]; then
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 3650 \
    -subj /CN=goose-honklab -keyout certs/client/key.pem -out certs/client/cert.pem 2>/dev/null
  chmod 600 certs/client/key.pem
  echo "made certs/client/cert.pem"
fi

# Solanum uses certfp_method = spki_sha256, so Atheme stores this fingerprint.
# bun tests/atheme-setup.ts adds it to the account goose with NickServ CERT ADD.
fp=$(openssl x509 -in certs/client/cert.pem -pubkey -noout | openssl pkey -pubin -outform DER | openssl dgst -sha256 -r | cut -d' ' -f1)
echo "client cert fingerprint (SPKI SHA-256): $fp"
