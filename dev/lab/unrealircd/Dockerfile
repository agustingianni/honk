# UnrealIRCd 6, built from the pinned release tarball.
FROM debian:12-slim
ARG UNREAL_VERSION=6.2.8
RUN apt-get update && apt-get install -y --no-install-recommends \
      build-essential pkg-config ca-certificates curl openssl \
      libssl-dev libpcre2-dev libargon2-dev libsodium-dev libc-ares-dev libcurl4-openssl-dev libjansson-dev \
    && rm -rf /var/lib/apt/lists/*
RUN useradd -m -u 10001 ircd
USER ircd
WORKDIR /home/ircd
RUN curl -fsSL -o u.tgz https://www.unrealircd.org/downloads/unrealircd-${UNREAL_VERSION}.tar.gz \
 && tar xzf u.tgz && rm u.tgz && cd unrealircd-${UNREAL_VERSION} \
 && B=/home/ircd/unrealircd && ./configure \
      --with-bindir=$B/bin --with-datadir=$B/data --with-pidfile=$B/data/unrealircd.pid \
      --with-controlfile=$B/data/unrealircd.ctl --with-confdir=$B/conf --with-modulesdir=$B/modules \
      --with-logdir=$B/logs --with-cachedir=$B/cache --with-docdir=$B/doc --with-tmpdir=$B/tmp \
      --with-privatelibdir=$B/lib --with-scriptdir=$B --with-nick-history=2000 \
      --with-permissions=0600 --enable-dynamic-linking --enable-ssl \
 && make -j4 && make install && cd .. && rm -rf unrealircd-${UNREAL_VERSION}
WORKDIR /home/ircd/unrealircd
CMD ["/home/ircd/unrealircd/bin/unrealircd", "-F"]
