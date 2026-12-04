#!/bin/sh
# Starts honk for the search clip (search.tape): a fresh HOME whose log holds three
# months of made-up chat (seed-log.ts), and fakeircd as the server. Stops fakeircd
# when honk quits. Run from the repo root.
set -eu

port=16967
home=$(mktemp -d)
export HOME="$home" XDG_STATE_HOME="$home/state" XDG_DATA_HOME="$home/data" XDG_CACHE_HOME="$home/cache"
export HONK_NO_UPDATE_CHECK=1 NODE_ENV=production

bun dev/fakeircd/cli.ts --port "$port" --network Libera.Chat --quiet &
ircd=$!
trap 'kill "$ircd" 2>/dev/null; rm -rf "$home"' EXIT INT TERM

bun scripts/tapes/seed-log.ts "$home/data/honk/logs.db" libera >/dev/null

cat >"$home/config.json" <<JSON
{
  "servers": [
    { "id": "libera", "host": "127.0.0.1", "port": $port, "tls": false,
      "nick": "goose", "channels": ["#honk", "#rust", "#bun"] }
  ]
}
JSON

clear
bun run src/index.tsx --config "$home/config.json"
