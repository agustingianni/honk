# Squid as Alpine ships it, with the one change every install makes, and two
# variants of that (#516):
#   squid.conf       stock, with "http_access allow localnet" turned on: CONNECT
#                    only to port 443 ("SSL_ports")
#   squid-open.conf  SSL_ports also has the IRC ports, as an admin would add them
#   squid-auth.conf  squid-open.conf with a login: user alice, password s3cret
FROM alpine:3.20
RUN apk add --no-cache squid openssl \
 && sed -i 's/^# http_access allow localnet$/http_access allow localnet/' /etc/squid/squid.conf \
 && grep -q '^http_access allow localnet$' /etc/squid/squid.conf \
 && sed 's/^acl SSL_ports port 443$/acl SSL_ports port 443 6667 6668 6697 6699/' /etc/squid/squid.conf > /etc/squid/squid-open.conf \
 && grep -q '^acl SSL_ports port 443 6667' /etc/squid/squid-open.conf \
 && printf 'alice:%s\n' "$(openssl passwd -apr1 s3cret)" > /etc/squid/passwd \
 && awk '/^http_access allow localnet$/ { print "auth_param basic program /usr/lib/squid/basic_ncsa_auth /etc/squid/passwd"; print "acl authed proxy_auth REQUIRED"; print "http_access deny !authed" } { print }' /etc/squid/squid-open.conf > /etc/squid/squid-auth.conf \
 && grep -q '^http_access deny !authed' /etc/squid/squid-auth.conf
EXPOSE 3128
CMD ["squid", "-N", "-f", "/etc/squid/squid.conf"]
