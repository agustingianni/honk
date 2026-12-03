#!/bin/sh
# First start: user goose (password labpass) with one network, ergo-plain.
set -e
CONF=/etc/soju/config
rm -f /data/admin.sock
if [ ! -f /data/soju.db ]; then
  echo labpass | sojudb -config $CONF create-user goose -admin
  soju -config $CONF &
  PID=$!
  for i in 1 2 3 4 5 6 7 8 9 10; do [ -S /data/admin.sock ] && break; sleep 0.5; done
  sojuctl -config $CONF user run goose network create -addr irc+insecure://ergo-plain:6667 -name ergo -nick goose
  wait $PID
else
  exec soju -config $CONF
fi
