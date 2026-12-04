#!/bin/sh
# Records the short feature clips in site/clips/, which the landing page and the
# docs show. Run from the repo root: bun run record-clips
# Or record some of them: bun run record-clips themes pins
# Needs vhs, ffmpeg and cwebp: brew install vhs webp
set -eu

for tool in vhs cwebp; do
	command -v "$tool" >/dev/null || {
		echo "record-clips: $tool is not installed (brew install vhs webp)" >&2
		exit 1
	}
done

if [ "$#" -eq 0 ]; then
	set -- omnibox themes settings pins search
fi

mkdir -p dist/clips site/clips
for clip in "$@"; do
	echo "Recording $clip..."
	vhs "scripts/tapes/$clip.tape" >/dev/null
	# The still image shown before a clip plays: WebP is a fifth of the PNG.
	cwebp -quiet -q 85 "dist/clips/$clip.png" -o "site/clips/$clip.webp"
done
