#!/bin/sh
# Runs `honk --demo` in a honk image with the hardening flags the README
# recommends, and checks that it works. CI runs it on every pull request, and
# the release runs it on each CPU before it pushes the image.
#
#   sh scripts/test-docker-image.sh honk-test:latest
#
# The demo must draw #honk, keep running, write no file, and exit 0 on docker
# stop.

set -eu

image=$1

id=$(docker run -d -t --network=none --read-only \
	--cap-drop=ALL --security-opt=no-new-privileges --pids-limit=64 --memory=256m \
	"$image" --demo)
trap 'docker rm -f "$id" >/dev/null 2>&1 || true' EXIT

fail() {
	echo "$1" >&2
	docker logs "$id" >&2 || true
	exit 1
}

running() {
	[ "$(docker inspect -f '{{.State.Running}}' "$id")" = true ]
}

# Wait up to 20 seconds for the demo to draw its first screen.
i=0
until docker logs "$id" 2>&1 | grep -q '#honk'; do
	i=$((i + 1))
	if [ "$i" -ge 40 ] || ! running; then
		fail "the demo did not draw #honk. Its output:"
	fi
	sleep 0.5
done

# Still running a moment later: it did not draw and then crash.
sleep 2
running || fail "the demo stopped on its own. Its output:"

# Nothing written: honk loads OpenTUI from the image, not from /tmp.
changes=$(docker diff "$id")
[ -z "$changes" ] || fail "the demo wrote files: $changes"

docker stop -t 5 "$id" >/dev/null
code=$(docker inspect -f '{{.State.ExitCode}}' "$id")
[ "$code" = 0 ] || fail "honk exited with $code after docker stop"

user=$(docker inspect -f '{{.Config.User}}' "$image")
[ "$user" = 65532:65532 ] || fail "the image runs as \"$user\", not 65532:65532"

echo "ok: $image"
