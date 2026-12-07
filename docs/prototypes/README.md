# UI prototypes

Throwaway prototypes for UI ideas. Nothing here is a design decision yet. Each
idea that we keep gets its own issue and its own pull request.

Open the HTML pages straight in a browser; they need no server. They load their
fonts from Google Fonts, and without network they fall back to your monospace
font. GitHub shows them as source, so download them first, or open them from a
clone:

```
open docs/prototypes/input-effects.html
```

## Input bar animations

`input-effects.html` is a carousel of 13 effects for the input bar, drawn on a
grid of terminal cells, so each one looks the way it would in honk:

| Effect | When it plays |
|---|---|
| Shimmer on the hint | You open a buffer where Enter does something else |
| Shimmer on the prompt | You type `/` |
| Pulse | You open a buffer where Enter does something else |
| Color wipe | You type `/` |
| Typewriter | You open a buffer where Enter does something else |
| Decrypt | You open a buffer where Enter does something else |
| Growing line | You type `/` |
| Line from the middle | You type `/` |
| Background flash | Someone says your nick |
| Spring label | You type `/` |
| Scanner | While honk connects or reconnects |
| Ctrl+C countdown | After the first Ctrl+C |
| Logo sweep | Once, when honk starts |

The rules for all of them:

- An effect runs once and stops. No timer runs while nothing moves.
- Each effect has its own config key, and all are off by default.

Two of them also run in honk on this branch: the shimmer on the prompt and the
shimmer on the hint. The code is `src/ui/shimmer.ts` and the parts of
`src/ui/ChatPane.tsx` marked `PROTOTYPE`.

```ts
// Starts one sweep each time the key changes to a new non-null value.
const center = useShimmer(commandMode ? `cmd:${promptLabel}` : null, promptText.length, 35);
// Cell i gets brighter the nearer it is to the center (cosine falloff, 3 cells wide).
const color = shimmerColor(i, center, theme.accent, theme.fgBright);
```

To see them, run honk against fakeircd and:

- type `/` in the input: the prompt shimmers once and its arrow turns yellow;
- get kicked from a channel, or open a channel link that is not joined yet, and
  switch to that buffer: the hint in the input shimmers once.

The input types its placeholder as a string, but the Textarea under it draws
`StyledText` too. The prototype casts it; a real version needs a proper type.

## Encrypted DMs

`encrypted-chats.html` is a carousel of 10 states of an encrypted DM between ann
and ben, for the encrypted DM work (ADR 0010, `docs/research/encrypted-dms.md` on
branch `prototype/e2e-dm`). It follows three rules from that research:

- U1: trust marks go only where a peer cannot type: the header, the mark and time
  columns, the prompt, the sidebar, the status bar, or an overlay. Never inside
  the message text.
- U2: the header says the state in words: `plain text`, `E2E: verified`.
- U4: you type the code you hear, and honk catches you typing your own code.

| State | What honk shows |
|---|---|
| Plain DM | The header says `plain text`. |
| Waiting for ben | `[E2E?]` in the prompt, and the placeholder says your plain text is held. |
| Compare the codes | An overlay shows your code, and you type ben's. When they match, the new state wipes across the sidebar, header, prompt, and status bar. |
| You typed your own code | `167 285 is YOUR code. Type the code ben reads to you.` Each side has its own code, so honk can check this. |
| Encrypted chat | A green bar on each encrypted line, and an "encrypted from here" divider. |
| Forged line (finding 19) | A plain line whose text imitates honk gets a red bar, `PLAIN` in the time column, and a tinted row. The header counts it: `1 plain line`. |
| A line that never arrived | A divider where the missing line belongs. |
| Blocked after a restart (finding 22) | The line stays in the input, and the note above it pulses once. It never shows as sent. |
| `/secure info` | Both codes, where the lock sits, what is not hidden, and `/secure off`. |
| Notification | `honk: ben`, then `(encrypted message)`. No text leaks. |

Open questions:

- Open item 5: the label for where the lock sits. The mockup says "Lock between
  your honk (vps.example.com) and ben's honk. The VPS can read it."
- How do fake notes (finding 15) look next to real ones?
