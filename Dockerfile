# The honk image: a release binary on a distroless base, for `docker run -it`.
# The release workflow builds it from the binaries it already built and tested,
# and CI builds it on every pull request. See docs/research/docker-image.md.
#
# distroless has no shell and no package manager: only glibc, which the binary
# needs, and a "nonroot" user (65532). Bun carries its own root certificates,
# so TLS works without ca-certificates. Dependabot updates the digest; the
# release checks Google's signature on it before it builds.
FROM gcr.io/distroless/base-nossl-debian13:nonroot@sha256:4006ac92504be607b70de01d1f64f38288c69fcd8faa820f6d3aed266ea32ac5

LABEL org.opencontainers.image.source="https://github.com/agustingianni/honk" \
      org.opencontainers.image.description="honk, an IRC client for your terminal" \
      org.opencontainers.image.licenses="MIT"

# amd64 or arm64. The workflows put each binary in dist/docker/<arch>/honk.
ARG TARGETARCH
# Owned by root and not writable, so honk cannot replace itself.
COPY --chmod=0555 dist/docker/${TARGETARCH}/honk /usr/local/bin/honk

# HOME is set for any --user, so the config, the Log and the state always go
# under it: mount a volume at /home/nonroot to keep them. A new image comes
# with each release, so honk's own update check is off.
ENV HOME=/home/nonroot \
    HONK_NO_UPDATE_CHECK=1 \
    TERM=xterm-256color
USER 65532:65532
WORKDIR /home/nonroot
ENTRYPOINT ["/usr/local/bin/honk"]
