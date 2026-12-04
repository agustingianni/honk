# Squid as Alpine ships it, with the one change every install makes, and two
# variants of that (#516):
#   squid.conf       stock, with "http_access allow localnet" turned on: CONNECT
#                    only to port 443 ("SSL_ports")
#   squid-open.conf  SSL_ports also has the IRC ports, as an admin would add them
#   squid-auth.conf  squid-open.conf with a login: user alice, password s3cret
#   squid-ntlm.conf  squid-open.conf that wants NTLM or Negotiate, and no Basic (#538).
#                    ntlm_fake_auth does a real NTLM handshake and takes any user.
#                    Negotiate is offered, but with no keytab no Kerberos login works.
#   squid-ntlm-basic.conf  squid-ntlm.conf that also takes Basic, as squid-auth.conf
FROM alpine:3.20
RUN apk add --no-cache squid openssl \
 && sed -i 's/^# http_access allow localnet$/http_access allow localnet/' /etc/squid/squid.conf \
 && grep -q '^http_access allow localnet$' /etc/squid/squid.conf \
 && sed 's/^acl SSL_ports port 443$/acl SSL_ports port 443 6667 6668 6697 6699/' /etc/squid/squid.conf > /etc/squid/squid-open.conf \
 && grep -q '^acl SSL_ports port 443 6667' /etc/squid/squid-open.conf \
 && printf 'alice:%s\n' "$(openssl passwd -apr1 s3cret)" > /etc/squid/passwd \
 && awk '/^http_access allow localnet$/ { print "auth_param basic program /usr/lib/squid/basic_ncsa_auth /etc/squid/passwd"; print "acl authed proxy_auth REQUIRED"; print "http_access deny !authed" } { print }' /etc/squid/squid-open.conf > /etc/squid/squid-auth.conf \
 && grep -q '^http_access deny !authed' /etc/squid/squid-auth.conf \
 && awk '/^http_access allow localnet$/ { print "auth_param negotiate program /usr/lib/squid/negotiate_kerberos_auth -s GSS_C_NO_NAME"; print "auth_param ntlm program /usr/lib/squid/ntlm_fake_auth"; print "acl authed proxy_auth REQUIRED"; print "http_access deny !authed" } { print }' /etc/squid/squid-open.conf > /etc/squid/squid-ntlm.conf \
 && grep -q '^auth_param ntlm program /usr/lib/squid/ntlm_fake_auth$' /etc/squid/squid-ntlm.conf \
 && sed 's|^auth_param ntlm program .*|&\nauth_param basic program /usr/lib/squid/basic_ncsa_auth /etc/squid/passwd|' /etc/squid/squid-ntlm.conf > /etc/squid/squid-ntlm-basic.conf \
 && grep -q '^auth_param basic program' /etc/squid/squid-ntlm-basic.conf
EXPOSE 3128
CMD ["squid", "-N", "-f", "/etc/squid/squid.conf"]
