# Live scenarios for the protocol layer

These run `src/irc/protocol/` against the real servers of the lab (`dev/lab/`,
all on 127.0.0.1). They are not unit tests: `bun run test` does not run them.

```
bun dev/lab/scenarios/run.ts                 # every scenario on the six servers
bun dev/lab/scenarios/run.ts a,c ergo,soju   # some scenarios on some servers
bun dev/lab/scenarios/bans.ts                # h: a K-line on a client in a container
```

- `HONK_LAB_CA`: the lab's TLS CA. Default `dev/lab/certs/cert.pem`.
- `HONK_LAB_RESULTS`: where the transcripts (`<scenario>-<server>.txt`) and
  `matrix.json` go. Default `dev/lab/scenarios/results/`, which git ignores.

Scenarios that change the lab for a short time, and put it back:

- `i` pauses each server's container for about 95 s (`docker pause`).
- `s` pauses the Atheme container, then stops and starts it again.
- `h` K-lines a client that runs in a container, then removes the K-line.

Scenarios through soju or ZNC share the Bouncer's one queue to ergo (soju
sends 10 lines, then 1 every 2 s). After `d` (45 JOINs and their PARTs), give
the queue a few minutes before the next soju or ZNC scenario, or run that
scenario again alone. The default run puts `d` last for this reason.

## The scenarios

| Id | What it checks |
|---|---|
| a | Register on plain and on TLS (STS moves ergo, InspIRCd and UnrealIRCd to TLS); caps and ISUPPORT; `ready` |
| b | SASL PLAIN with a UTF-8 password; on Solanum + Atheme also the NickServ method (IDENTIFY after 001, `ready` after 900, then a JOIN to a `+r` channel works); a password where the server has no sasl stops at once |
| s | Atheme hung: the attempt ends after 20 s with a reason and logs in after the unpause. Atheme stopped: 906 retries with backoff, and logs in after the start |
| c | One cap the server refuses in the first CAP REQ: the retry per cap gets the real caps |
| d | JOIN of 45 channels: lines of at most 510 bytes; `join()` holds back what CHANLIMIT would refuse |
| e | 1500 bytes of text, a 1000-character /me, and a Latin-1 line, seen by a second client |
| f | A paste of 50 lines of about 400 bytes with the default pacing |
| g | CHATHISTORY with `request()`; History gets the typed view (a /me is a CTCP ACTION); multiline; the limit clamped to ISUPPORT |
| h | A K-line while connected: stopped, no reconnect |
| h432 | A 432 at login: stopped, no reconnect |
| i | A dead link: found, reconnected, rejoined with the key (not through a Bouncer) |
| j | A Bouncer's replayed JOINs on a fresh start (#51): the PING fence marks them, `ready.restored` lists them, a later JOIN is real |
| k | A subscriber that throws: the others and the read loop go on |
| z | ZNC's buffer is a `znc.in/playback` batch, taken as History; its ref comes back |
| zj | ZNC `*status jump`: a second 001 on the same link |

## Results, 2026-11-28

Bun 1.4.5, the lab as in `dev/lab/README.md`. Each cell is what the scenario
printed; details are in the transcripts.

| Scenario | ergo | InspIRCd | UnrealIRCd | Solanum | soju | ZNC |
|---|---|---|---|---|---|---|
| a | PASS | PASS | PASS | PASS | PASS | PASS |
| b | PASS | PASS | PASS | PASS | PASS | PASS |
| s | N/A | N/A | N/A | PASS | N/A | N/A |
| c | PASS | PASS | PASS | PASS | PASS | PASS |
| d | PASS | PASS | PASS | PASS | PASS | PASS |
| e | PASS | PASS | PASS | PASS | PASS | PASS |
| f | PASS | PASS | PASS | PASS | PASS | PASS |
| g | PASS | N/A | PASS | N/A | PASS | N/A |
| h | PASS | PASS | PASS | PASS | N/A | N/A |
| h432 | PASS | PASS | PASS | PASS | N/A | N/A |
| i | PASS | PASS | PASS | PASS | PASS | PASS |
| j | N/A | N/A | N/A | N/A | PASS | PASS |
| k | PASS | PASS | PASS | PASS | PASS | PASS |
| z | N/A | N/A | N/A | N/A | N/A | PASS |
| zj | N/A | N/A | N/A | N/A | N/A | PASS |

Why N/A:

- s: only Solanum has separate services (Atheme) in the lab.
- g: InspIRCd and Solanum offer no `draft/chathistory`; ZNC's History is
  `znc.in/playback` (z).
- h, h432: soju and ZNC accept any nick and have no K-line of their own.
- j: the other servers are not Bouncers, so nothing is replayed.
- z, zj: ZNC only.

Notes:

- b on InspIRCd, UnrealIRCd and ZNC: no sasl cap, so a password stops with
  `sasl-unavailable` and 1 connect in 10 s. On Solanum the SASL account was
  `umlaut` with `pässwörd-日本`, and the NickServ method's JOIN to `+r`
  `#honk-reg` got 366.
- s: the hung case ended at 20.0 s with "SASL: the server's services did not
  answer in 20 s". The down case got 906, waited, and logged in on a later
  attempt with 0 stops.
- d: CHANLIMIT is 10 on UnrealIRCd and 15 on Solanum. `join()` held back 35
  and 30 channels, and no 405 came.
- e: ergo refuses the Latin-1 line itself (`FAIL PRIVMSG INVALID_UTF8`), so
  ergo, soju and ZNC show no decoding; InspIRCd, UnrealIRCd and Solanum
  delivered "café € naïve" as windows-1252.
- f: 25.9 s on ergo, 45.4 s on InspIRCd, 241.0 s on UnrealIRCd, 45.1 s on
  Solanum, 25.8 s on soju, 96.8 s on ZNC.
- g and i on soju first FAILED in the full run, because d had filled soju's
  queue to ergo: the /me echo came after the History request, and the JOIN of
  i got no answer before the pause. Run alone after that, both PASS.
- j on soju: soju sent 001, 005, 422, then the replayed JOINs, then the PONG
  of the fence; all 27 JOINs came before the PONG. On ZNC: 001, MOTD, the
  JOINs, then the PONG.
