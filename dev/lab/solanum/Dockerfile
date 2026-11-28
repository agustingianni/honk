# Solanum (the ircd of Libera.Chat), built from a pinned git commit.
FROM debian:12-slim
# netbase gives /etc/services; without it authd can not parse resolv.conf
# (getaddrinfo(ns, "domain") fails) and every client hangs at "Looking up your hostname".
ARG SOLANUM_COMMIT=b87fc7bb9c4b6a1c0e604adebb95b8096feb7c34
RUN apt-get update && apt-get install -y --no-install-recommends \
      build-essential pkg-config meson ninja-build flex bison git ca-certificates \
      libssl-dev libsqlite3-dev libltdl-dev openssl \
      netbase \
    && rm -rf /var/lib/apt/lists/*
RUN useradd -m -u 10001 ircd
USER ircd
WORKDIR /home/ircd
RUN git clone https://github.com/solanum-ircd/solanum src && cd src && git checkout ${SOLANUM_COMMIT} \
 && meson setup build --optimization 2 --prefix=/home/ircd/solanum \
 && meson compile -C build && meson install -C build \
 && cd .. && rm -rf src
WORKDIR /home/ircd/solanum
CMD ["/home/ircd/solanum/bin/solanum", "-foreground"]
