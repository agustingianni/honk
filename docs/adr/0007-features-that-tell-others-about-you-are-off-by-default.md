# A feature that tells other people about you is off by default, with its own key

Some features send other people something about you: your local time, that you
are typing, or your IP address. honk builds such a feature only when someone
wants it. When it is built, it is off by default, and one config key turns it
on. That key turns on that one feature and nothing else.

```text
ctcpTime     "utc" (default) or "local": CTCP TIME tells your time zone only with "local"
sendTyping   false (default): honk sends no typing notices               (#190)
dcc          { "enabled": false } (default): honk ignores DCC offers     (#383)
```

A reply that tells nothing new is on by default. CTCP VERSION gives honk's
version and website, but not your OS or CPU. CTCP PING sends back the asker's
own text. CTCP TIME in UTC tells the time, which everyone knows already.
`"ctcpReplies": false` stays the one switch that turns every CTCP reply off.

## Why

honk should tell other people as little about you as it can. A user who did
not read about a feature must not give anything away by having it. A key per
feature says exactly what it changes, so the README can list each one in
"What honk tells other people", with the key next to it.

DCC is the strongest case. Accepting a DCC offer opens a direct connection to
the sender, who then sees your IP address. A file transfer also writes data
from a stranger to your disk. So with DCC on, honk still asks before each
offer.

## Considered options

- **One `privacy` key with profiles, such as `strict` and `standard`.** A
  profile hides what it turns on: the user must read the docs to know whether
  `standard` tells their time zone. A new feature would also change what an
  old profile means. Rejected in #382.
- **On by default, with a key to turn it off.** Users who never read the
  config would leak their time zone or IP address without knowing it.

## Consequences

- Each new feature of this kind adds its key to `AppConfig` in
  `src/types.ts`, and one line to the README section "What honk tells other
  people".
- `"ctcpReplies": false` is not renamed, so old configs keep working.
