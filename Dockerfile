# The honk image: a release binary on a distroless base, for `docker run -it`.
# The release workflow builds it from the binaries it already built and tested,
# and CI builds it on every pull request. See docs/research/docker-image.md.
#
# distroless has no shell and no package manager: only glibc, which the binary
# needs, and a "nonroot" user (65532). Bun carries its own root certificates,
# so TLS works without ca-certificates. Dependabot updates the digest, and
# scripts/verify-base-image.sh checks Google's signature on it.
FROM gcr.io/distroless/base-nossl-debian13:nonroot@sha256:4006ac92504be607b70de01d1f64f38288c69fcd8faa820f6d3aed266ea32ac5

LABEL org.opencontainers.image.source="https://github.com/agustingianni/honk" \
      org.opencontainers.image.description="honk, an IRC client for your terminal" \
      org.opencontainers.image.licenses="MIT"

# amd64 or arm64. The workflows put the files for each CPU in dist/docker/<arch>/.
ARG TARGETARCH
# Owned by root and not writable, so honk cannot replace itself. 0555 and not
# 0444: --chmod also applies to the folders COPY creates, which need x.
COPY --chmod=0555 dist/docker/${TARGETARCH}/honk /usr/local/bin/honk
# OpenTUI's renderer, from the same node_modules the binary was built from.
# The binary carries a copy too, but would unpack it into /tmp and load it from
# there, so a --read-only container would need a /tmp that allows exec. With
# OPENTUI_LIB_PATH, honk loads this one and writes nothing.
COPY --chmod=0555 dist/docker/${TARGETARCH}/libopentui.so /usr/local/lib/honk/libopentui.so

# HOME is set for any --user, so the config, the Log and the state always go
# under it: mount a volume at /home/nonroot to keep them. A new image comes
# with each release, so honk's own update check is off, and `honk upgrade`
# says to pull the image, not to run install.sh.
ENV HOME=/home/nonroot \
    OPENTUI_LIB_PATH=/usr/local/lib/honk/libopentui.so \
    HONK_NO_UPDATE_CHECK=1 \
    HONK_UPGRADE_HINT="docker pull ghcr.io/agustingianni/honk:latest" \
    TERM=xterm-256color
USER 65532:65532
WORKDIR /home/nonroot
ENTRYPOINT ["/usr/local/bin/honk"]
