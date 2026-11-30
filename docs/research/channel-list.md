# Listing and searching the channels on a server

Research notes, 2026-11-29, for #270. Numbers come from runs on that day: 13
public networks, the local lab (`dev/lab`), and honk's own parser and fuzzy
matcher on a Mac. The scripts are in `dev/lab/channel-list/`. Text marked
**Recommendation** is advice, not fact.

## Summary

1. A channel list is small for honk. The largest real list was Libera with
   `LIST >0`: 12,189 channels, 1.4 MB. Parsing 31,500 channels from 9 networks
   takes 16 ms and about 9 MB.
2. The hard part is the server rules about when you may ask. Solanum allows one
   LIST per 10 seconds for the whole server and answers others with 263. Some
   servers refuse LIST in the first minute after connecting, or without a
   services login.
3. Running the omnibox ranking over channel topics is too slow on big lists
   (up to 67 ms per key). Ranking the name and matching a substring in the topic
   takes 4 to 9 ms per key on the same 31,500 channels.
4. Lists change slowly. After 93 minutes, under 1.5% of channels came or went,
   all of them small, and fewer than 0.4% changed topic. Only user counts drift.
5. IRCv3 has nothing for paging or searching LIST. ELIST `C` and `T` cannot keep
   a cache fresh.
6. **Recommendation:** fetch when the picker opens, keep the list per server in
   memory with its age, show an old list at once and refresh it in the
   background, filter and rank locally, and treat 263 as "try again", never as
   "no channels". This is what #270 specifies.

## Contents

- [Real networks](#real-networks)
- [Server rules](#server-rules)
- [The lab](#the-lab)
- [Cost inside honk](#cost-inside-honk)
- [How fast lists change](#how-fast-lists-change)
- [Standards](#standards)
- [What other clients do](#what-other-clients-do)
- [How to run the scripts](#how-to-run-the-scripts)

## Real networks

One full `LIST` from a fresh connection, with `probe.ts`. The time is from
sending LIST to receiving 323.

| Network | ISUPPORT | Channels | Bytes | Time |
|---|---|---|---|---|
| Libera | `ELIST=CMNTU SAFELIST` | 6,556 | 1.02 MB | 7.0 s first, 0.3 to 1.2 s later |
| Libera, `LIST >0` | | 12,189 | 1.42 MB | 3.5 s |
| IRCnet | none | 5,071 | 0.27 MB | 0.7 s |
| Snoonet | `ELIST=CMNTU SAFELIST` | 4,558 | 0.61 MB | 0.4 s (after a 60 s wait) |
| QuakeNet | none | 4,455 | 0.30 MB | 0.4 s |
| Rizon | `ELIST=CMNTU SAFELIST` | 4,326 | 0.43 MB | 0.2 s |
| EFnet | `ELIST=U SAFELIST` | 3,472 | 0.19 MB | 0.5 s |
| DALnet | `ELIST=cmntu SAFELIST` | 2,935 | 0.34 MB | 0.4 s |
| OFTC | `ELIST=CMNTU SAFELIST` | 2,906 | 0.30 MB | 0.2 s |
| Undernet | none | 1,325 | 0.18 MB | 0.4 s |
| hackint | `ELIST=CMNTU SAFELIST` | 476 | 0.05 MB | 0.2 s |
| ergo.chat | `ELIST=U SAFELIST` | 251 | 0.01 MB | 0.2 s (after a 60 s wait) |
| GIMPnet | `ELIST=MNUCT SAFELIST` | 89 | 0.01 MB | 0.2 s |
| EsperNet | `ELIST=CTU SAFELIST` | refused | | needs a services login |

Solanum hides channels with fewer than 3 users from a plain LIST
(`displayed_usercount = 3`); `LIST >0` shows them. On Libera they are 5,635 of
12,189 channels. netsplit.de counts about 21,600 channels on Libera
(https://netsplit.de/networks/top100.php), so even `LIST >0` does not show all of
them; secret (+s) channels are never listed.

Libera's first LIST took 7 s and later ones under 1.2 s. Solanum sends the reply
in steps, using at most half of the client's SendQ
(https://github.com/solanum-ircd/solanum/blob/main/modules/m_list.c).

## Server rules

| What happened | Where | Meaning |
|---|---|---|
| `263 ... LIST :This command could not be completed because it has been used recently, and is rate-limited.`, then an empty 323 | Libera, hackint (Solanum); OFTC, Rizon, EFnet say "Server load is temporarily too heavy" | One timestamp for the whole server: any user's LIST in the last `pace_wait` (default 10 s) blocks yours. It happened on our first LIST too. A retry after 20 s always worked. |
| `NOTICE :This server requires that you wait 1m0s after connecting before you can use /LIST` | ergo.chat | Ergo's `list-delay`, default 0, set to 1 minute there. |
| `NOTICE :*** You cannot view the channel list right now. Please login to an account or try again in 54s.` | Snoonet | The same idea on InspIRCd. |
| `NOTICE :/LIST requires services login`, then 263 | EsperNet | No list without an account. |
| `NOTICE :Usage of /list for listing all channels is deprecated. Please use "/squery alis help" instead.` | IRCnet | The list still came, with this notice once or twice. The advice is stale: `SQUERY alis :help` gets `408 alis :No such service`; `SERVLIST` names the service `Clis@irc.ircnet.ca` ("Channel List Service"), and `SQUERY Clis :help` answers. Checked 2026-11-30. |
| The `*rust*` mask was ignored, all channels came back | ergo (lab) | Server-side masks are not reliable. |
| `C<60` returned nearly the whole list | DALnet, GIMPnet | These servers read `C<` the other way round; the spec warns of this (https://modern.ircdocs.horse/#elist-parameter). On Libera `C<60` returned 1 channel and `T<1440` returned 42. |
| A filtered LIST (`>100`) got 263 | Libera | Filters use up the same 10 s slot. |

The research also found, from source code:

- InspIRCd's optional `securelist` module sends a fake list (5 channels, topic
  "Fake channel for confusing spambots") during the wait after connecting
  (https://github.com/inspircd/inspircd/blob/insp4/src/modules/m_securelist.cpp).
- UnrealIRCd's example config refuses LIST for 60 s after connecting unless you
  are identified (https://github.com/unrealircd/unrealircd/blob/unreal60_dev/doc/conf/examples/example.conf).
- ircd-ratbox without SAFELIST cuts the list off at 90% of the SendQ
  (https://github.com/ahf/ircd-ratbox/blob/master/modules/m_list.c).
- ngIRCd cuts the list off at `MaxListSize`
  (https://github.com/ngircd/ngircd/blob/master/doc/sample-ngircd.conf.tmpl).
- InspIRCd shows a +p channel as `*` with an empty topic
  (https://github.com/inspircd/inspircd/blob/insp4/src/coremods/core_list.cpp).

Services-side search: Atheme's alis (`/msg alis LIST *rust* -min 10 -topic
*foo*`) returns at most 64 channels, with `-skip` for more
(https://github.com/atheme/atheme/blob/master/help/default/alis/list,
https://libera.chat/guides/findingchannels). Libera and
EsperNet have it. IRCnet's server notice still points to `/squery alis`, but its
service is now Clis (`/squery Clis help`).

## The lab

`populate.ts` filled the lab servers with 3,000 channels, one user each, and
`probe.ts` listed them after a 65 s wait.

| Server | Channels listed | Time | Notes |
|---|---|---|---|
| ergo 2.19.1 | about 2,450 (still filling) | 18 to 25 ms | ignores the `*rust*` mask |
| InspIRCd 4.12.1 | about 1,900 (still filling) | 12 ms | `*rust*` took 2 s and `>1` took 4 s: fakelag |
| UnrealIRCd 6.2.8 | about 1,250 (still filling) | 5.1 to 5.3 s | sends LIST slowly, paced by SendQ |
| Solanum | 0 | | one user per channel is under `displayed_usercount = 3`; a second LIST 1 s later got 263 |
| soju (in front of ergo) | same as ergo | 21 to 30 ms | passes LIST through |
| ZNC 1.9.1 (in front of ergo) | same as ergo | 87 to 94 ms | passes LIST through |

soju sends LIST only to the bound network, does not merge networks, and gives
up after 30 s (https://codeberg.org/emersion/soju/src/branch/master/downstream.go).
ZNC's `route_replies` sends 321, 322 and 323 to the client that asked
(https://github.com/znc/znc/blob/master/modules/route_replies.cpp).

## Cost inside honk

`bench.ts` feeds the raw 322 lines through honk's `LineFramer`,
`decodeLine` and `parseMessage` in 16 KiB chunks, then searches with
`src/ui/fuzzy.ts`.

| | Libera (6,556) | 9 networks (31,522) | Synthetic 100,000 | Synthetic 500,000 |
|---|---|---|---|---|
| Bytes on the wire | 1.03 MB | 3.10 MB | 9.95 MB | 50 MB |
| Parse | 5.8 ms | 16 ms | 49 ms | 238 ms |
| Memory (with a lowercase topic copy) | 3.9 MB | 9.2 MB | 29 MB | 102 MB |
| Sort by users | 0.8 ms | 2.5 ms | 8 ms | 40 ms |
| Cache as JSON / gzip | 0.96 / 0.34 MB | 2.97 / 0.97 MB | 9.5 / 3.1 MB | 48 / 15 MB |
| Read and parse the JSON | 2.2 ms | 8 ms | 27 ms | 134 ms |

Search, milliseconds per key, on the 9 networks (31,522 channels):

| Query | Omnibox ranking on name and topic | Omnibox ranking on name only | Name ranking + topic substring |
|---|---|---|---|
| `r` | 40 | 9.6 | 9.0 |
| `ru` | 59 | 5.7 | 5.5 |
| `rust` | 67 | 3.9 | 3.8 |
| `linux` | 29 | 3.9 | 3.9 |
| `zzqx` (no match) | 13 | 3.3 | 3.3 |

On 100,000 channels the last method takes 9 to 36 ms per key, and on 500,000 it
takes 45 to 161 ms.

The cost is in the fzf-style dynamic programming over long topics. Narrowing
(searching only the previous key's matches) did not help: the first key is the
most expensive one, and it has nothing to narrow.

The last method gives, for "rust":

```
##rust(1051) #debian-rust(182) ##rust-offtopic(80) #gentoo-rust(70) #rust-embedded(68) #bitcoin-rust(38) #rusticl(21) #wikimedia-rust(17)
```

While running this, a DALnet topic with "İ" crashed `fuzzyMatch`. That was #271,
fixed in #275.

**Recommendation:** rank the name with the omnibox ranking, then add channels
whose topic contains the query (2 or more characters), more users first. Show at
most 200 rows. No index is needed below about 100,000 channels.

## How fast lists change

`churn.ts` compares two snapshots of the same network.

| Network | 1 to 2 min | 33 min | 93 min |
|---|---|---|---|
| Libera | +1 -4, users 2%, topics 0 | +13 -11, users 10%, topics 3 | +23 -18, users 15%, topics 5 |
| DALnet | | +14 -28, users 7%, topics 2 | +38 -38, users 11%, topics 10 |
| Rizon | +0 -0, users 0%, topics 0 | +1 -4, users 2%, topics 2 | +11 -13, users 4%, topics 5 |
| OFTC | | +2 -1, users 2%, topics 1 | +5 -2, users 4%, topics 2 |

"+13 -11" means 13 channels added and 11 removed; "users 10%" means 10% of the
channels kept changed their user count. In every snapshot, no channel with 10 or
more users was added or removed.

**Recommendation:** a list some hours old is still good for finding a channel,
if the picker shows its age. Keep it in memory and refresh it in the background
when it is older than about 5 minutes. A disk cache would let the picker show
something in the first minute after connecting, when some servers refuse LIST;
at about 1 MB for Libera and 2 ms to load, it is cheap. That is a follow-up, not
part of #270.

## Standards

- `LIST [<channel>{,<channel>}] [<elistcond>{,<elistcond>}]`; replies 321
  (optional), 322 `<client> <channel> <count> :<topic>`, 323. ELIST letters: C
  creation time, M mask, N negated mask, T topic time, U user count. SAFELIST
  promises that a full LIST does not disconnect you
  (https://modern.ircdocs.horse/#list-message).
- IRCv3 has no spec or draft for a paged LIST, a channel search, or a channel
  directory. The closest is a comment about channel tags on
  https://github.com/ircv3/ircv3-ideas/issues/107.
- With `labeled-response`, a labeled LIST comes back in one batch, which marks
  the end of the reply but gives no paging. honk never labels LIST
  (`canLabel` in `src/irc/protocol/requests.ts`), because the reply is too big
  to hold, and soju routes the reply to the right client without a label.
- ELIST `C` and `T` cannot keep a cache fresh: some servers swap their meaning,
  Ergo and ngIRCd do not have them, nothing reports removed channels or user
  counts, and on Solanum they use up the same 10 s slot as a full LIST.
- `channel-rename` sends RENAME only to members, so a cached list can keep an
  old name (https://ircv3.net/specs/extensions/channel-rename).

## What other clients do

| Client | When it sends LIST | How it works |
|---|---|---|
| HexChat | "Download List" button | Window with user count, name/topic, wildcard or regex filters; sends `LIST >n` when ELIST has U; adds rows every 250 ms (https://github.com/hexchat/hexchat/blob/master/src/fe-gtk/chanlist.c) |
| WeeChat 4.2+ | `/list` | A buffer filtered locally by name, topic, users or an expression; the help says it "can be slow on large networks" (https://weechat.org/files/doc/weechat/stable/weechat_user.en.html) |
| Halloy | When Channel Discovery opens | Stale after 5 minutes; substring search for 1 or 2 characters, fuzzy after; at most 150 rows, by users (https://github.com/squidowl/halloy/blob/main/data/src/channel_discovery.rs) |
| KiwiIRC | Refresh button | Keeps rows until 323, drops `*` rows, substring search from 3 characters, 200 per page (https://github.com/kiwiirc/kiwiirc/blob/master/src/components/ChannelList.vue) |
| Konversation | Refresh button | Swaps in the new list at 323; filter waits 300 ms after typing (https://invent.kde.org/network/konversation/-/blob/master/src/irc/channellistpanel.cpp) |
| Quassel | Search button | Sends the name mask to the server, filters all columns locally (https://github.com/quassel/quassel/blob/master/src/qtui/channellistdlg.cpp) |
| The Lounge | `/list` | Keeps only the top 500 by users, no search (https://github.com/thelounge/thelounge/blob/master/server/plugins/irc-events/list.ts) |
| mIRC | Alt+L dialog | Saves the downloaded list (https://www.mirc.co.uk/help/mirc.doc) |
| irssi, senpai, catgirl, gamja | `/list` | Lines in a window |

None of them sends LIST when connecting.

## How to run the scripts

See `dev/lab/channel-list/README.md`.
