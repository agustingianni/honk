FROM alpine:3.21
RUN apk add --no-cache dante-server \
 && adduser -D -H -s /sbin/nologin alice \
 && echo "alice:s3cret" | chpasswd
COPY sockd-open.conf sockd-auth.conf /etc/
