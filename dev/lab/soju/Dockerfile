# soju, built from a pinned git commit (the one the lab results came from).
FROM golang:1.25-bookworm AS build
ARG SOJU_COMMIT=8bff925bd7b952babe085eedac6c5f9eb68e39c5
RUN git clone https://github.com/emersion/soju /src && cd /src && git checkout ${SOJU_COMMIT}
WORKDIR /src
RUN go build -o /out/ ./cmd/soju ./cmd/sojuctl ./cmd/sojudb
FROM debian:12-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/*
COPY --from=build /out/ /usr/local/bin/
WORKDIR /data
CMD ["soju", "-config", "/etc/soju/config"]
