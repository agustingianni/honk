# tinyproxy as Alpine ships it, but open to the lab's networks, and two variants (#516):
#   tinyproxy.conf       stock: CONNECT to any port (no ConnectPort line)
#   tinyproxy-443.conf   ConnectPort 443 and 563, as Debian's tinyproxy.conf has them
#   tinyproxy-auth.conf  BasicAuth alice s3cret
FROM alpine:3.20
RUN apk add --no-cache tinyproxy \
 && sed -i '/^Allow /d' /etc/tinyproxy/tinyproxy.conf \
 && ! grep -q '^Allow ' /etc/tinyproxy/tinyproxy.conf \
 && { cat /etc/tinyproxy/tinyproxy.conf; printf 'ConnectPort 443\nConnectPort 563\n'; } > /etc/tinyproxy/tinyproxy-443.conf \
 && { cat /etc/tinyproxy/tinyproxy.conf; printf 'BasicAuth alice s3cret\n'; } > /etc/tinyproxy/tinyproxy-auth.conf
EXPOSE 8888
CMD ["tinyproxy", "-d", "-c", "/etc/tinyproxy/tinyproxy.conf"]
