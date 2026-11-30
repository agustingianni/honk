# IRCnet ircd 2.11.3: a real server with no CAP command.
FROM debian:bookworm-slim AS build
RUN apt-get update && apt-get install -y --no-install-recommends build-essential git ca-certificates zlib1g-dev libncurses-dev autotools-dev && rm -rf /var/lib/apt/lists/*
RUN git clone --depth 1 --branch v2.11.3 https://github.com/ircnet/ircd /src
WORKDIR /src
# The bundled config.guess predates aarch64.
RUN cp /usr/share/misc/config.guess /usr/share/misc/config.sub support/
RUN ./configure --prefix=/opt/ircd
RUN cd "$(ls -d *-*-*/ | head -1)" && sed -i 's|^#define USE_IAUTH|#undef USE_IAUTH|' config.h && make && make install

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends zlib1g && rm -rf /var/lib/apt/lists/*
RUN useradd -r irc2
COPY --from=build /opt/ircd /opt/ircd
# ircd.conf comes from compose.yaml, as a read-only mount.
RUN chown -R irc2 /opt/ircd
USER irc2
# -t: stay in the foreground and log to stderr.
# -p standalone: no split mode. Without it, a server with no links stays in split mode
# (ircd raises the M-line's 0 servers and 0 users to at least 10 and 5000), and joining
# a new channel fails with "437 #chan :Nick/channel is temporarily unavailable".
CMD ["/opt/ircd/sbin/ircd", "-t", "-p", "standalone"]
