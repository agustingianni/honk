# Privoxy as Alpine ships it, listening on every address, and a variant that
# forwards to the lab's Tor, as people run it in front of Tor (#516):
#   config      stock: CONNECT to any port
#   config-tor  forward-socks5t / tor:9050 .
FROM alpine:3.20
RUN apk add --no-cache privoxy \
 && cd /etc/privoxy && for f in *.new; do cp "$f" "${f%.new}"; done \
 && sed -i 's/^listen-address  127.0.0.1:8118$/listen-address  0.0.0.0:8118/; /^logfile /d' config \
 && grep -q '^listen-address  0.0.0.0:8118$' config \
 && { cat config; echo 'forward-socks5t / tor:9050 .'; } > config-tor \
 && find /etc/privoxy -type f -exec chmod 644 {} +
EXPOSE 8118
CMD ["privoxy", "--no-daemon", "--user", "privoxy", "/etc/privoxy/config"]
