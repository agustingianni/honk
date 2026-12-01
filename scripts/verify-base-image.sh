#!/bin/sh
# Checks that the base image in the Dockerfile, pinned by digest, was signed by
# Google's distroless build. CI runs it on every pull request, so a Dependabot
# bump of the digest is checked before it merges, and the release runs it again
# before it builds. Needs cosign.

set -eu

base=$(sed -n 's/^FROM //p' Dockerfile)
cosign verify "$base" \
	--certificate-oidc-issuer https://accounts.google.com \
	--certificate-identity keyless@distroless.iam.gserviceaccount.com >/dev/null
echo "ok: $base"
