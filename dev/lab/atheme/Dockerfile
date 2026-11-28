# Atheme IRC services (what Libera.Chat runs), built from a pinned git commit.
# 7.2.12, the last release, has no protocol/solanum and no SCRAM module, so
# this builds master (commit bf55352, 2026-11-10), the 7.3 line.
FROM debian:12-slim
ARG ATHEME_COMMIT=bf55352ddf7ecdacc9c3f7058c5ba05f28887676
RUN apt-get update && apt-get install -y --no-install-recommends \
      build-essential pkg-config git ca-certificates \
      libssl-dev libidn11-dev \
    && rm -rf /var/lib/apt/lists/*
RUN useradd -m -u 10002 atheme
USER atheme
WORKDIR /home/atheme
# libssl gives the crypto provider (SCRAM, ECDSA); libidn gives SASLprep (SCRAM).
RUN git clone https://github.com/atheme/atheme src && cd src && git checkout ${ATHEME_COMMIT} \
 && git submodule update --init \
 && ./configure --prefix=/home/atheme/atheme --with-openssl --with-idn --disable-nls \
      --disable-contrib --without-perl --without-ldap \
 && make -j"$(nproc)" && make install \
 && cd .. && rm -rf src
WORKDIR /home/atheme/atheme
# -b creates an empty database on the first start (the atheme-data volume).
CMD ["/bin/sh", "-c", "db=/home/atheme/atheme/etc/services.db; [ -f $db ] || set -- -b; exec /home/atheme/atheme/bin/atheme-services -n -c /lab/atheme.conf \"$@\""]
