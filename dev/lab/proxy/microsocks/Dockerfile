FROM alpine:3.21 AS build
RUN apk add --no-cache build-base curl
# On musl, microsocks gives each thread 8 KB of stack, and crashes (exit 139) on the
# first connection on arm64. 64 KB is what it uses where PTHREAD_STACK_MIN is unknown.
RUN curl -fsSL https://github.com/rofl0r/microsocks/archive/refs/tags/v1.0.4.tar.gz | tar xz \
 && sed -i 's/MAX(8\*1024, PTHREAD_STACK_MIN)/MAX(64*1024, PTHREAD_STACK_MIN)/' microsocks-1.0.4/sockssrv.c \
 && grep -q 'MAX(64\*1024, PTHREAD_STACK_MIN)' microsocks-1.0.4/sockssrv.c \
 && make -C microsocks-1.0.4
FROM alpine:3.21
COPY --from=build /microsocks-1.0.4/microsocks /usr/local/bin/microsocks
