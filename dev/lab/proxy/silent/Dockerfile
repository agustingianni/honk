# A "proxy" that takes the TCP connection and never says a word.
FROM alpine:3.21
RUN apk add --no-cache socat
CMD ["socat", "TCP-LISTEN:1080,fork,reuseaddr", "SYSTEM:sleep 3600"]
