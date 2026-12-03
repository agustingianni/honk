#!/bin/sh
# Writes the files the proxy lab needs into generated/ (not in git):
#   generated/certs/cert.pem, key.pem  a self-signed certificate for the host names "ergo" and "soju"
#   generated/ssh/key, key.pub         the key check.ts logs in to sshd with, for ssh -D
#   generated/ircd.yaml                ../ergo/ircd.yaml with its STS port moved to 6697
#   generated/ircd-nosts.yaml          the same with STS and fakelag off, for the plain-text and traffic cases
# Safe to run again: it keeps a certificate and a key that already exist.
set -eu
cd "$(dirname "$0")"
mkdir -p generated/certs generated/ssh
# A certificate from before soju was in the lab is made again.
if ! openssl x509 -in generated/certs/cert.pem -noout -ext subjectAltName 2>/dev/null | grep -q DNS:soju; then
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 365 \
    -subj "/CN=ergo" -addext "subjectAltName=DNS:ergo,DNS:soju" \
    -keyout generated/certs/key.pem -out generated/certs/cert.pem 2>/dev/null
  # ergo reads the key as its own user.
  chmod 644 generated/certs/key.pem
fi
[ -f generated/ssh/key ] || ssh-keygen -q -t ed25519 -N "" -C honk-proxy-lab -f generated/ssh/key
# The main lab publishes ergo's TLS port as 16697. Here honk reaches ergo:6697 through a proxy.
sed 's/^        port: 16697$/        port: 6697/' ../ergo/ircd.yaml > generated/ircd.yaml
grep -q '^        port: 6697$' generated/ircd.yaml || { echo "setup.sh: no STS port in ../ergo/ircd.yaml" >&2; exit 1; }
# The first "enabled: true" after "sts:" is STS's own.
awk '/^    sts:$/ { sts = 1 } sts && /^        enabled: true$/ { sub(/true/, "false"); sts = 0 } { print }' generated/ircd.yaml > generated/ircd-nosts.yaml
grep -A6 '^    sts:$' generated/ircd-nosts.yaml | grep -q 'enabled: false' || { echo "setup.sh: could not turn STS off" >&2; exit 1; }
# ergo-plain also takes the traffic cases: a flood of lines must not be slowed to 2 a second.
awk '/^fakelag:$/ { f = 1 } f && /^    enabled: true$/ { sub(/true/, "false"); f = 0 } { print }' generated/ircd-nosts.yaml > generated/ircd-nosts.tmp
mv generated/ircd-nosts.tmp generated/ircd-nosts.yaml
grep -A2 '^fakelag:$' generated/ircd-nosts.yaml | grep -q 'enabled: false' || { echo "setup.sh: could not turn fakelag off" >&2; exit 1; }
echo "proxy lab files are in $(pwd)/generated"
