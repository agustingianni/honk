#!/bin/sh
# Session claim 24: does InspIRCd escape "=" in an ISUPPORT value? Starts a
# throwaway InspIRCd with network="a=b c", reads 005, removes it.
cd "$(dirname "$0")/.."
docker run --rm -d --name honklab-insp-escape -p 127.0.0.1:16679:6667 \
  -v "$PWD/inspircd/insp-escape.conf:/inspircd/conf/inspircd.conf:ro" \
  -v "$PWD/inspircd/common.conf:/inspircd/conf/common.conf:ro" \
  -v "$PWD/certs:/certs:ro" inspircd/inspircd-docker:4.12.1 >/dev/null
sleep 6
bun -e '
import { Probe, Transcript } from "./probe.ts";
const t = new Transcript("session claim 24 on insp (network=\"a=b c\")");
const p = await Probe.open("a", { host: "127.0.0.1", port: 16679, tls: false }, t);
await p.register("esc1");
await p.waitFor(/ 005 .*NETWORK/);
p.destroy();
t.save("results/s24-isupport-escape-insp-a.txt");
'
docker rm -f honklab-insp-escape >/dev/null
grep NETWORK results/s24-isupport-escape-insp-a.txt
