# A Docker image for honk

Research notes, 2026-12-01, for a planned image at `ghcr.io/agustingianni/honk`.
The facts about honk come from reading `src/` at commit 205647d and from runs
on that day. The binaries were built with `bun run release` (Bun 1.4.5) in a
scratch clone of that commit. The image tests ran on a Mac with Apple Silicon
and Docker Desktop (engine 29.9.3): linux/arm64 natively, linux/amd64 under
emulation. Action versions and commit SHAs come from `gh api` on that day. Text
marked **Recommendation** is advice, not fact.

## Summary

1. The Linux binaries are not static. The arm64 glibc build needs
   `libc.so.6`, `libm`, `libpthread`, `libdl` and the loader, and nothing
   else (the x64 one was run but not listed). So `scratch`
   and `distroless/static` fail with "exec /honk: no such file or directory".
   `gcr.io/distroless/base-nossl-debian13` is the smallest base that works:
   about 70 MB compressed per CPU, of which honk is about 62 MB.
2. honk needs a writable `/tmp` that allows exec. Bun writes the embedded
   OpenTUI library to `/tmp/.bun-<uid>-<hash>.so` (about 8 to 9 MB) and loads
   it from there. With `--read-only` alone, or with a plain `--tmpfs /tmp`
   (which Docker mounts `noexec`), honk stops at start. `--tmpfs /tmp:exec`
   works.
3. No CA certificates, no shell, no `/etc/passwd` entry and no network are
   needed for the demo. TLS works without any CA file, because Bun carries its
   own root certificates. The demo runs with `--network=none`, `--read-only`,
   `--cap-drop=ALL`, `--pids-limit=16` and `--memory=64m`.
4. Build the image from the binaries the `build` job already made, with a
   Dockerfile that only does `COPY` by `TARGETARCH`. With no `RUN` step, one
   runner builds both CPUs and nothing is emulated. With `SOURCE_DATE_EPOCH`
   and `rewrite-timestamp=true`, two builds gave the same image digest.
5. **Recommendation:** build the image into an OCI archive in a read-only job,
   smoke test that archive in the existing `test` matrix on both CPUs, then
   push the same bytes with `skopeo` (already on the runner) in a job that
   holds `packages: write` and runs no build code. `publish` then waits for
   the image, so a release is only public when its image is there too.
6. **Recommendation:** sign the image with `actions/attest-build-provenance`
   (`push-to-registry: true`), as the binaries are signed now. Users check it
   with `gh attestation verify oci://ghcr.io/agustingianni/honk:0.3.0 -R
   agustingianni/honk`, which worked without `docker login` for a public
   image. Skip cosign and BuildKit's own provenance and SBOM: they add little
   here (see [Supply chain trust](#supply-chain-trust)).
7. Pin the base by digest and let Dependabot's `docker` ecosystem bump it,
   with the same 7-day cooldown. A `build(deps)` bump makes no release, so a
   base image fix only ships with the next release.
8. A new package on ghcr.io starts private. Making it public is one click in
   the package settings and cannot be undone.

## Contents

- [What honk needs at run time](#what-honk-needs-at-run-time)
- [Choosing the base image](#choosing-the-base-image)
- [Building for two CPUs](#building-for-two-cpus)
- [Publishing to ghcr.io](#publishing-to-ghcrio)
- [Supply chain trust](#supply-chain-trust)
- [Container permissions](#container-permissions)
- [Docker Desktop on Windows](#docker-desktop-on-windows)
- [Costs](#costs)
- [Recommended setup](#recommended-setup)

## What honk needs at run time

### Libraries

`readelf -d` and `objdump -T` on the binaries built that day:

| Binary | Needs | Newest glibc symbol |
|---|---|---|
| `honk-linux-arm64` | `libc.so.6`, `ld-linux-aarch64.so.1`, `libpthread.so.0`, `libdl.so.2`, `libm.so.6` | `GLIBC_2.17` |
| `honk-linux-x64` | dynamically linked, loader `/lib64/ld-linux-x86-64.so.2` | not measured |
| `honk-linux-arm64-musl` | `libstdc++.so.6`, `libc.musl-aarch64.so.1` | |

So the glibc binary needs glibc and nothing more. It does not need
`libstdc++`. The musl binary needs `libstdc++` and `libgcc`, which is why
`scripts/test-in-container.sh` runs `apk add libstdc++ libgcc` on Alpine.

### Files honk writes

From the code. `~` is `os.homedir()`, which Bun takes from `HOME`.

| What | Path | Code |
|---|---|---|
| Config | `~/.config/honk/config.json` (it does **not** read `XDG_CONFIG_HOME`) | `src/config.ts` `defaultConfigPath` |
| User themes | `~/.config/honk/themes` | `src/themes/index.ts` |
| Log | `$XDG_DATA_HOME/honk/logs.db`, or `~/.local/share/honk/logs.db`, plus `logs.db.lock` and SQLite's `-wal` and `-shm` | `src/log/log.ts` |
| State, STS policies, Channel lists | `$XDG_STATE_HOME/honk/` (`state.json`, `sts.json`, `sts.json.lock`, `channels/`), or `~/.local/state/honk/` | `src/state.ts`, `src/irc/protocol/sts.ts` |
| Update check cache | `$XDG_CACHE_HOME/honk/update-check.json`, or `~/.cache/honk/` | `src/updateCheck.ts` |
| Install receipt (read by `honk upgrade`) | `$XDG_STATE_HOME/honk/receipt.json` | `src/upgrade.ts` |
| Temp files | `<file>.<pid>.tmp` next to each file, then a rename | `src/writeFileAtomic.ts` |
| OpenTUI's native library | `/tmp/.bun-<uid>-<hash>.so` | Bun, see below |

honk opens no listening socket (no `Bun.listen` or `Bun.serve` in `src/`).
`docker diff` after a demo run shows only:

```
C /tmp
A /tmp/.bun-65532-3a9ae6daac708d40.so
```

The demo writes no Log, no state and no STS file (`src/index.tsx`: "the demo
keeps no log", and the `demo ? ... : ...` branches). When honk can't write a
file, it keeps going: the Log is off with a notice, and the state and STS
policies stay in memory. A run with `--read-only` and no volume connected to a
server and kept running.

### The embedded native library needs an exec /tmp

OpenTUI's renderer is a native library (`libopentui.so`, 7.8 MB for arm64,
8.9 MB for x64 in `node_modules/@opentui/core-linux-*`). `bun build --compile`
embeds it, and at run time Bun writes it to the temp folder and opens it from
there. These are the results:

```
--read-only
  error: Failed to initialize OpenTUI render library: Failed to open library
  "/$bunfs/root/libopentui-fhpfenyn.so": ... No such file or directory
--read-only --tmpfs /tmp
  error: ... "/tmp/.bun-65532-3a9ae6daac708d40.so": failed to map segment
  from shared object
--read-only --tmpfs /tmp:exec                      -> demo runs
--read-only --tmpfs /work:exec -e TMPDIR=/work     -> demo runs
```

So Bun follows `TMPDIR`, and the folder must allow exec. The Docker docs list
`exec` as a `--tmpfs` option but do not say that `noexec` is the default
(https://docs.docker.com/engine/storage/tmpfs/); the failure above shows that
it is.

**Update, 2026-12-01, after these notes:** OpenTUI reads `OPENTUI_LIB_PATH`
before it uses the embedded copy (`resolveNativeLibraryPath` in
`@opentui/core`). The image now ships `libopentui.so` from the same
`node_modules` as the binary and sets that variable, so honk loads the library
from the image and writes nothing to `/tmp`. With that, `--read-only` alone
runs the demo, and `docker diff` is empty. The `--tmpfs /tmp:exec` flag in the
commands below is no longer needed. The folders that COPY creates must keep
their `x` bit, so the Dockerfile uses `--chmod=0555`, not `0444`.

### HOME, USER and the nick

Docker sets `HOME` from `/etc/passwd` for the container's user. For a user ID
with no entry it sets `HOME=/`. Measured:

```
$ docker run --rm -t debian:12-slim sh -c 'echo $HOME'
/root
$ docker run --rm -t --user 4242 debian:12-slim sh -c 'echo "$HOME $USER"'
/
```

Docker does not set `USER`. honk's default nick is `process.env.USER ||
"guest"` (`src/config.ts`), so in a container the nick is `guest` unless the
user passes `--nick`. **Recommendation:** set `ENV HOME=/home/nonroot` in the
image, so honk writes under the same folder for any `--user`. With that ENV,
`--user 1000:1000` still saw `HOME=/home/nonroot`.

### TLS to IRC servers

Bun ships its own root certificates, so the image needs no `ca-certificates`.
Test in `debian:12-slim`, which has no `/etc/ssl/certs`, with the Bun inside
the honk binary (`BUN_BE_BUN=1`):

```
$ docker run --rm --entrypoint sh honk-on-debian-slim -c 'ls /etc/ssl/certs;
    BUN_BE_BUN=1 /honk -e "...fetch(https://api.github.com/zen)...;
    tls.connect({host: github.com, port: 443})..."'
ls: cannot access '/etc/ssl/certs': No such file or directory
fetch 200
tls authorized true
```

honk uses `node:tls` for IRC (`src/irc/protocol/transport.ts`), the same code
path as the `tls.connect` above. I did not find the Bun doc page that states
this, so the test above is the evidence.

### Other behavior that matters in a container

- Update check: `HONK_NO_UPDATE_CHECK` with any non-empty value turns it off.
  `CI` and `--demo` turn it off too (`src/updateCheck.ts`
  `updateCheckDisabled`). A pulled image never changes, so the notice would
  only point at a newer image.
- Links: with no `DISPLAY` and no `WAYLAND_DISPLAY`, `linkOpener` returns
  undefined and links are left to the terminal's own click
  (`src/openUrl.ts`). In a container, both are unset.
- Copy: OpenTUI tries the host clipboard and also sends OSC 52 to the terminal
  (`src/clipboard.ts`, `destination: "all-available"`). In a container there
  is no host clipboard, so the result is "sent": the terminal on the user's
  machine gets the text, if it accepts OSC 52.
- `honk upgrade` in the image refuses with: "honk upgrade only replaces a copy
  that install.sh installed, and there is no install receipt at
  /home/nonroot/.local/state/honk/receipt.json ...". That is safe. The message
  then suggests `curl ... | sh`, which is wrong advice inside a container.
- Signals: honk runs as PID 1. It handles SIGTERM itself, so `docker stop`
  ended it with exit code 0 in about a second in every run. `--init` is not
  needed.
- Memory and processes: `docker stats` showed 54 MiB and 14 PIDs (threads
  count as PIDs) for the demo, and 54 MiB and 16 PIDs for a session connected
  to fakeircd.

## Choosing the base image

Each base with the arm64 binary at `/honk`, built and run on that day.
"Demo" means `honk --demo` on a pseudo-terminal: still running after 5
seconds, `#honk` on the screen, and exit 0 after `docker stop`. Size is
`docker save | gzip -6`, close to what a registry stores.

| Base | `--version` | Demo | Compressed | Notes |
|---|---|---|---|---|
| `scratch` | `exec /honk: no such file or directory` | no | | no loader, no libc |
| `gcr.io/distroless/static-debian12:nonroot` | same error | no | | no libc |
| `gcr.io/distroless/base-nossl-debian12:nonroot` | ok | ok | 68.0 MB | glibc, CA certs, tzdata, passwd |
| `gcr.io/distroless/cc-debian12:nonroot` | ok | ok | 71.3 MB | adds libgcc, libstdc++ |
| `cgr.dev/chainguard/glibc-dynamic:latest` | ok | ok | 66.0 MB | Wolfi, adds libstdc++ |
| `alpine:3.22` + `apk add libstdc++ libgcc`, musl binary | ok | ok | 64.1 MB | has a shell and apk |
| `debian:12-slim` | ok | ok | 90.6 MB | has a shell and apt |

The final Dockerfile (in [Recommended setup](#recommended-setup)) uses
`base-nossl-debian13`. Its multi-CPU OCI archive measured 70.5 MB (amd64) and
71.0 MB (arm64) of compressed layers.

The distroless docs describe the variants: `static` has "ca-certificates, A
/etc/passwd entry for a root user, A /tmp directory, tzdata", `base-nossl` adds
glibc, and `base` adds libssl
(https://github.com/GoogleContainerTools/distroless/blob/main/base/README.md).
Distroless is now on Debian 13 and recommends naming the Debian version in the
tag, such as `-debian13`
(https://github.com/GoogleContainerTools/distroless/blob/main/README.md). The
`nonroot` tag runs as user 65532. Its `/etc/passwd` in the test image:

```
root:x:0:0:root:/root:/sbin/nologin
nobody:x:65534:65534:nobody:/nonexistent:/sbin/nologin
nonroot:x:65532:65532:nonroot:/home/nonroot:/sbin/nologin
```

It has no `/bin/sh` and no setuid or setgid files (checked under `/bin`,
`/sbin`, `/usr/bin`, `/usr/sbin`, `/usr/local/bin`).

Chainguard describes `glibc-dynamic` as a "Base image with just enough to run
arbitrary glibc binaries" that "also includes libstdc++"
(https://images.chainguard.dev/directory/image/glibc-dynamic/overview). The
page says the image is free but does not say which tags are; I could not
confirm the tag policy.

**Recommendation:** `gcr.io/distroless/base-nossl-debian13:nonroot`, pinned by
digest. It is the smallest base that works with the glibc binary that
`test-linux.sh` already tests on Debian and Ubuntu. It has no shell, no
package manager and a ready non-root user. The Alpine image is a little
smaller, but it adds a shell and `apk`, and it needs the musl binary. Note
that a shell-less image is not a locked-down one: `BUN_BE_BUN=1` turns the
honk binary into a full Bun, which runs any JavaScript. That is fine for a
client the user runs on purpose.

## Building for two CPUs

### What the release already has

The `build` job uploads `dist/honk-*.gz` as the `binaries` artifact. The
`test` job runs them on amd64 and arm64 runners. The image should hold those
same bytes, so a user can check the binary inside the image against the
attestation that `publish` makes (see
[Supply chain trust](#supply-chain-trust)).

### Option A: one Dockerfile, both CPUs, one runner

BuildKit sets `TARGETARCH` to `amd64` or `arm64` for each platform. Docker's
docs say these build arguments "are automatically available" in the
Dockerfile (https://docs.docker.com/build/building/multi-platform/). The
Dockerfile picks the file by that name:

```dockerfile
ARG TARGETARCH
COPY --chmod=0555 dist/docker/${TARGETARCH}/honk /usr/local/bin/honk
```

The workflow puts the files there first:

```sh
mkdir -p dist/docker/amd64 dist/docker/arm64
gzip -dc dist/honk-linux-x64.gz > dist/docker/amd64/honk
gzip -dc dist/honk-linux-arm64.gz > dist/docker/arm64/honk
```

Emulation (QEMU) is only needed to run programs for the other CPU during the
build. Docker's page says emulation is used "to build the image for the
specified platforms" when there is no cross-compilation, and that it is slow
for compute-heavy steps (same page). A Dockerfile with only `FROM`, `COPY`,
`ENV`, `USER`, `WORKDIR` and `ENTRYPOINT` runs nothing, so it needs no QEMU.
This is my reading of how BuildKit works; I could not test it without
emulation, because Docker Desktop always has QEMU installed.

Multi-platform output needs a builder that can hold it: the default `docker`
driver failed with "OCI exporter is not supported for the docker driver", and a
`docker-container` builder (what `docker/setup-buildx-action` makes) worked.
Docker says the classic image store can't hold multi-platform images, and that
Docker Engine 29 and later use the containerd store by default (same page).
The `ubuntu-24.04` runner image has Docker 28.0.4 and Buildx 0.39.1
(https://github.com/actions/runner-images/blob/main/images/ubuntu/Ubuntu2404-Readme.md).

### Option B: each CPU on its own runner, joined by digest

Docker's older guide pushed each platform by digest from its own runner and
joined them with `docker buildx imagetools create`. The current page instead
points to Docker's reusable workflow (`docker/github-builder`), which does the
split and the join itself
(https://docs.docker.com/build/ci/github-actions/multi-platform/). This is
worth it when each platform compiles code. honk's image compiles nothing, so
it only adds jobs and a second push.

### Option C: the image built in the existing test matrix

Each `test` runner could build its own platform and push it by digest, and a
last job could join them. That gives the push permission to the jobs that run
the test scripts, which is what the workflow keeps apart today.

### Reproducible output

BuildKit uses `SOURCE_DATE_EPOCH` for the `created` times, and
`rewrite-timestamp=true` on the exporter also sets the file times inside the
layers (https://github.com/moby/buildkit/blob/master/docs/build-repro.md).
Buildx reads `SOURCE_DATE_EPOCH` from the environment (same page), and
Docker's GitHub Actions page sets it with `env:` on the build step
(https://docs.docker.com/build/ci/github-actions/reproducible-builds/).
Test, twice, with the binaries touched before each run:

```
$ SOURCE_DATE_EPOCH=1764547200 docker buildx build --builder honkrepro \
    --platform linux/amd64,linux/arm64 --provenance=false \
    --output type=oci,dest=out1.tar,rewrite-timestamp=true .
run 1: sha256:d1fe382435e3414e5c3db92159497ffd869c2c373f2edab3727cbccbbba345f7
run 2: sha256:d1fe382435e3414e5c3db92159497ffd869c2c373f2edab3727cbccbbba345f7
no SOURCE_DATE_EPOCH: sha256:d727984c6d3f517bc663632d15808c9227894b825113893e27b4ed12c7d0bf1a
```

Two things break this in a workflow if left alone. `docker/metadata-action`
sets the label `org.opencontainers.image.created` to the build time; its README
shows how to set it to the commit time instead:
`org.opencontainers.image.created={{commit_date 'YYYY-MM-DDTHH:mm:ss.SSS[Z]'}}`
(https://github.com/docker/metadata-action/blob/v6.2.0/README.md). And
BuildKit's provenance holds the run's details, so `provenance: false` keeps the
index digest the same.

**Recommendation:** Option A, with `outputs:
type=oci,dest=honk-image.tar,rewrite-timestamp=true`, in a job with only
`contents: read`. The archive then goes to the test matrix and to the push
job as an artifact.

## Publishing to ghcr.io

### Permissions

The `GITHUB_TOKEN` needs `packages: write` to push. A package pushed from a
workflow is linked to the repository and "automatically inherits the access
permissions of the linked repository"
(https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry).
The attestation step needs `id-token: write` and `attestations: write`, as in
the `publish` job now (https://github.com/actions/attest/blob/v4.2.2/README.md).
That README also lists `artifact-metadata: write`, for a "storage record", but
says storage records "can only be created for artifacts built from
organization-owned" repositories. agustingianni/honk is owned by a user
(`gh api repos/agustingianni/honk` says `"owner": "User"`), so set
`create-storage-record: false` and leave that permission out.

### Visibility

"When you first publish a package, the default visibility is private."
To make it public: the package page, "Package settings", "Danger Zone",
"Change visibility", "Public". "Once you make a package public, you cannot make
it private again."
(https://docs.github.com/en/packages/learn-github-packages/configuring-a-packages-access-control-and-visibility).
So the first release pushes a private package, and the maintainer makes it
public by hand once. Public package storage and transfer are free
(https://docs.github.com/en/billing/concepts/product-billing/github-packages).

### Labels and annotations

GitHub reads three keys
(https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry):

- `org.opencontainers.image.source`: the repository URL, which links the
  package to it.
- `org.opencontainers.image.description`: text, at most 512 characters, shown
  on the package page. For a multi-CPU image it is read from the index's
  annotations, not from a label.
- `org.opencontainers.image.licenses`: an SPDX id such as `MIT`, at most 256
  characters.

`docker/metadata-action` fills these and `title`, `url`, `version`, `created`
and `revision` from the repository (its README shows the output). With
`DOCKER_METADATA_ANNOTATIONS_LEVELS: manifest,index` it also writes them as
index annotations (same README), which GitHub needs for the description. The
keys are defined in the OCI image spec
(https://github.com/opencontainers/image-spec/blob/main/annotations.md).

### Tags

The workflow runs on a push to `main`, not on a tag push, so
`type=semver` needs the tag as a `value`. `{{version}}` of `v1.2.3` is `1.2.3`,
and `{{major}}.{{minor}}` is `1.2`. `latest` is added by default for
`type=semver` (metadata-action README, "Latest tag"). For v0.3.0:

```
ghcr.io/agustingianni/honk:0.3.0
ghcr.io/agustingianni/honk:0.3
ghcr.io/agustingianni/honk:latest
```

The README also shows how to leave out `{{major}}` while it is 0. In the
recommended setup, the push job makes the tags itself with `skopeo`, so the
metadata step is only used for labels and annotations.

### Where the job goes, and who holds the write permission

Today the workflow keeps third-party build code (packages, the compiler) in
`build`, with read access only, and keeps write access in `publish`, which runs
no build code. The image build runs BuildKit, which `setup-buildx-action`
starts from the `moby/buildkit` image: that is third-party build code too.

`skopeo` is on the runner image (1.13.3 on ubuntu-24.04, same runner README).
It can push an OCI archive unchanged. Its `--preserve-digests` option will
"Fail if the digest cannot be preserved"
(https://github.com/containers/skopeo/blob/v1.13.3/docs/skopeo-copy.1.md).
Tested with skopeo 1.25.1 and a local `registry:2`:

```
$ skopeo copy --all --preserve-digests --dest-tls-verify=false \
    oci-archive:/x/out1.tar docker://honkreg:5000/honk:0.3.0
$ skopeo inspect --raw --tls-verify=false docker://honkreg:5000/honk:0.3.0 | sha256sum
d1fe382435e3414e5c3db92159497ffd869c2c373f2edab3727cbccbbba345f7  -
```

That is the digest of the archive built above, so the bytes that were tested
are the bytes that are pushed. `skopeo copy oci-archive:... docker-daemon:...`
also loads the archive into Docker, picking the runner's CPU; the demo ran from
the loaded image.

**Recommendation:**

```
release-please -> build -> image -> test (binaries and image, both CPUs)
                                      -> image-push -> publish
```

- `image`: builds the OCI archive. `contents: read` only.
- `test`: also loads the archive and runs the demo with the hardening flags,
  on each CPU natively.
- `image-push`: `packages: write`, `id-token: write`, `attestations: write`.
  It runs only the download, `skopeo` and the attest action, which `publish`
  already uses.
- `publish` needs `image-push`. So the release is public only when its image
  is there, like the binaries. The cost: when ghcr.io is down, the release
  waits until the failed job is run again.

## Supply chain trust

### GitHub artifact attestations for the image

`actions/attest-build-provenance` v4 "is simply a wrapper on top of
`actions/attest`" and new setups should use `actions/attest`
(https://github.com/actions/attest-build-provenance/blob/v4.2.2/README.md).
The workflow already uses `attest-build-provenance` v4.2.2, so using the same
action keeps one pin for Dependabot. For an image, it takes `subject-name`
(the image name with no tag) and `subject-digest`, and `push-to-registry: true`
stores the attestation in the registry next to the image
(https://github.com/actions/attest/blob/v4.2.2/README.md). The digest to sign
is the index digest, the one a tag points to.

GitHub says artifact attestations alone give "SLSA v1.0 Build Level 2", and
that Build Level 3 needs the build to run in a reusable workflow that isolates
it (https://docs.github.com/en/actions/concepts/security/artifact-attestations;
levels at https://slsa.dev/spec/v1.0/levels). It also says attestations "are
*not* a guarantee that an artifact is secure". A public repository signs with
the Sigstore public-good instance and the transparency log.

### How a user verifies

`gh attestation verify` takes `oci://<image>` and needs `--repo` or `--owner`;
`--signer-workflow` pins the workflow file, and the default predicate type is
SLSA provenance v1 (https://cli.github.com/manual/gh_attestation_verify). The
manual says "if you provide an OCI URL, you must already be authenticated with
its container registry", and GitHub's how-to says to run `docker login
ghcr.io` first
(https://docs.github.com/en/actions/how-tos/secure-your-work/use-artifact-attestations/use-artifact-attestations).
In my test, a public image verified with no ghcr.io login in
`~/.docker/config.json` (gh 2.103.3):

```
$ gh attestation verify oci://ghcr.io/astral-sh/uv:latest -R astral-sh/uv --format json
-> 1 attestation, predicate https://slsa.dev/provenance/v1,
   subject ghcr.io/astral-sh/uv,
   signer https://github.com/astral-sh/uv/.github/workflows/publish-docker-image.yml@refs/heads/main
```

(The output above is shortened from the JSON.) For honk the commands would be:

```sh
# The image: made by this repository's release workflow.
gh attestation verify oci://ghcr.io/agustingianni/honk:0.3.0 \
  --repo agustingianni/honk \
  --signer-workflow agustingianni/honk/.github/workflows/release-please.yml

# The binary inside the image is the same file as the release binary, so the
# binary's own attestation (from the publish job) checks it too.
id=$(docker create ghcr.io/agustingianni/honk:0.3.0)
docker cp "$id":/usr/local/bin/honk ./honk-from-image
docker rm "$id"
gh attestation verify ./honk-from-image --repo agustingianni/honk
```

The second check works because `publish` already attests the unpacked
binaries (`subject-path: dist/honk-*` after `gzip -dk`). `docker create`
takes the machine's own CPU; to check the other one, add `--platform
linux/arm64` or `--platform linux/amd64` (not tested).

### BuildKit provenance and SBOM

`docker/build-push-action` adds provenance by default, with `mode=max` in a
public repository, and adds an SBOM only with `sbom: true`. Attestations are
not added with `load: true` or the `docker` exporter
(https://docs.docker.com/build/ci/github-actions/attestations/). They are
stored as extra manifests in the index with the platform `unknown/unknown`
(https://docs.docker.com/build/metadata/attestations/attestation-storage/),
and they are not signed.

The SBOM comes from the BuildKit Syft scanner and covers the final stage
(https://docs.docker.com/build/metadata/attestations/sbom/). For this image
that list is short. Syft on the test image found only the base's Debian
packages:

```
base-files 13.8+deb13u8, ca-certificates 20250419+deb13u1,
libc6 2.41-12+deb13u5, media-types 13.0.0, netbase 6.5,
tzdata 2026f-0+deb13u1, tzdata-legacy 2026f-0+deb13u1
```

It does not see Bun or the npm packages inside the compiled binary.

**Recommendation:** `provenance: false` and `sbom: false` on the build step.
The signed GitHub attestation covers provenance, the image stays reproducible,
and the package page shows no `unknown/unknown` entries. If an SBOM is wanted
later, it should list honk's own packages (from `bun.lock`), attested with
`actions/attest` `sbom-path`. I did not check which tool turns `bun.lock` into
SPDX or CycloneDX.

### cosign

`sigstore/cosign-installer` would add a cosign signature next to the image.
GitHub's attestation is already a Sigstore bundle in the same public log. A
cosign signature helps a user whose policy tool only speaks `cosign verify`,
such as a Kubernetes admission controller. People run honk in a terminal, not
in a cluster. **Recommendation:** skip it. I did not check whether `cosign
verify-attestation` can read the attestations that `actions/attest` pushes.

cosign is useful in one place: distroless signs its images keylessly, and its
README gives the command to check a base image
(https://github.com/GoogleContainerTools/distroless/blob/main/README.md):

```sh
cosign verify gcr.io/distroless/base-nossl-debian13:nonroot \
  --certificate-oidc-issuer https://accounts.google.com \
  --certificate-identity keyless@distroless.iam.gserviceaccount.com
```

That could run in the read-only `image` job, or by hand when reviewing a
Dependabot bump.

### Pinning the base and keeping it fresh

Docker's guide says pinning by digest gives supply chain integrity, but "you're
opting out of automated security fixes", and suggests Dependabot with
`package-ecosystem: "docker"`
(https://docs.docker.com/build/building/best-practices/). Dependabot's parser
reads `FROM image:tag@sha256:<digest>` lines in files named like `Dockerfile`
or `Containerfile`, and when the tag stays the same it refreshes only the
digest, with the cooldown applied to digests too
(https://github.com/dependabot/dependabot-core/blob/main/docker/lib/dependabot/docker/file_parser.rb,
https://github.com/dependabot/dependabot-core/blob/main/docker/lib/dependabot/docker/update_checker.rb).
That matches a moving tag such as `nonroot` with a pinned digest.

```yaml
  - package-ecosystem: docker
    directory: /
    schedule:
      interval: weekly
    cooldown:
      default-days: 7
    # "build(deps): bump ...", as AGENTS.md asks. No changelog line.
    commit-message:
      prefix: build
      include: scope
```

A `build` commit makes no release (AGENTS.md), so a new base digest reaches
users with the next `feat` or `fix` release. Docker's guide says to "rebuild
your images regularly" (same best-practices page). For a base fix that
matters, the maintainer cuts a release.

### OpenSSF Scorecard

The repository runs no Scorecard workflow today. What its checks would see
(https://github.com/ossf/scorecard/blob/main/docs/checks.md):

- Pinned-Dependencies: "For Dockerfiles used in building and releasing your
  project, pin dependencies by hash." The digest pin covers the `FROM` line.
  A `# syntax=docker/dockerfile:1` line would pull another image by tag, so
  the recommended Dockerfile has none (the built-in frontend handled
  `COPY --chmod`).
- Token-Permissions: read-only at the top level, which `permissions: {}`
  is. Packages write "Allows an attacker to publish packages", but "points
  are not reduced if the job utilizes a recognized packaging action or
  command". I did not check whether `skopeo copy` counts as recognized.
- Signed-Releases looks at release assets, not images.

### Image scanning

Grype on the test image (scanning a `docker save` tar) found 14 matches, all in
`libc6`: 1 High, 4 Medium, 2 Low, 7 Negligible. Debian marks several "won't
fix". Nothing in honk itself, because the scanner does not see inside the
binary.

**Recommendation:** no scan gate in the release. It would fail on base
findings that honk can't fix, and it would miss honk's own packages. The
Dependabot digest bumps carry the Debian fixes. If a scan is wanted, a weekly
scheduled job could post results to code scanning; it needs
`security-events: write`. Docker Scout's policy also checks that the base is
current (best-practices page), but it needs a Docker account.

## Container permissions

### Baked into the image

| Setting | Why |
|---|---|
| Base `nonroot`, `USER 65532:65532` | honk needs no root. Docker's guide: "If a service can run without privileges, use `USER` to change to a non-root user." |
| `COPY --chmod=0555` | The binary is owned by root, so honk can't overwrite it. |
| No shell, no package manager, no setuid files | Checked in the test image. |
| `ENV HOME=/home/nonroot` | Same data folder for any `--user` (see above). The base already owns `/home/nonroot` for 65532, mode 0700. |
| `ENV HONK_NO_UPDATE_CHECK=1` | The image is updated by pulling. |
| `ENV TERM=xterm-256color` | Docker sets `TERM=xterm` with `-t`; an image ENV wins over that (measured). Most terminals today do 256 colors. |
| `ENTRYPOINT ["/usr/local/bin/honk"]` | `docker run image --demo` passes `--demo` to honk. |
| No `VOLUME` | A `VOLUME` would make a new anonymous volume on every run, also for the demo. The data path is documented instead. Docker's guide does suggest `VOLUME` for data; for a client that is often run once, a documented path is simpler. |

No `COLORTERM` and no `LANG`. OpenTUI's native library reads `COLORTERM`,
`WT_SESSION`, `TERM_PROGRAM` and `OPENTUI_FORCE_TRUECOLOR` (found with
`strings` on `libopentui.so`), so the user's terminal decides. honk ignores
the locale on purpose: `wantsAscii` only looks at `TERM` being `dumb` or
`linux` (`src/ui/glyphs.ts`).

### Flags on docker run

Each row was tested with the demo unless it says otherwise. The rows "for a
server" and the volume row were tested with a session connected to fakeircd
on the host (plain text, default bridge network), with `--read-only --tmpfs
/tmp:exec,size=32m --cap-drop=ALL --security-opt=no-new-privileges
--pids-limit=64 --memory=256m -v <volume>:/home/nonroot` all at once.

| Flag | Works? | Why |
|---|---|---|
| `-it` | needed | `-i` for keys, `-t` for the pseudo-terminal OpenTUI draws on |
| `--read-only` | only with an exec `/tmp` | Bun writes the OpenTUI library to the temp folder |
| `--tmpfs /tmp:exec,size=32m` | yes | the library is 8 to 9 MB; tested with `size=16m` too |
| `--network=none` | yes for the demo | the demo sends nothing (no update check either) |
| default bridge network | yes for a server | honk only makes outgoing connections; it needs DNS and TCP (6697 for TLS) |
| `--cap-drop=ALL` | yes | honk needs no capability |
| `--security-opt=no-new-privileges` | yes | nothing in the image gains privileges |
| `--pids-limit=64` | yes | 14 to 16 PIDs seen; `--pids-limit=16` also ran the demo |
| `--memory=256m` | yes | 54 MiB seen; `--memory=64m` also ran the demo |
| `--user 12345:12345` | yes | no passwd entry needed; with `ENV HOME` honk still finds its folder. A named volume made for 65532 would then not be writable (not tested) |
| `-v honk:/home/nonroot` | yes | a new named volume gets the folder's owner (65532) and mode from the image; `logs.db`, `state.json` landed there, mode 0600 |
| `--userns-remap`, rootless Docker | not tested | user 65532 maps to a host sub-UID; nothing in honk depends on the real UID |

What is in the volume after one session:

```
drwx------ 65532 .
drwx------ 65532 ./.local/state/honk
-rw------- 65532 ./.local/state/honk/state.json
drwx------ 65532 ./.local/share/honk
-rw------- 65532 ./.local/share/honk/logs.db
-rw------- 65532 ./.local/share/honk/logs.db.lock
```

A config file can come in the same volume, at `.config/honk/config.json`, or
with `--config`. Mounting a single file over `config.json` is a poor fit:
honk writes the config through a temp file and a rename (theme picker,
`/save`), and a rename over a bind-mounted file fails. Mount a folder instead.

Later, `honk serve` will listen on a port. It then needs `-p
127.0.0.1:<port>:<port>` and a server that listens on `0.0.0.0` inside the
container, which changes the `127.0.0.1` advice in
`docs/research/server-and-clients.md` for this one case.

### Recommended command lines

Try the demo. It needs no network and no storage:

```sh
docker run -it --rm --network=none --read-only --tmpfs /tmp:exec,size=32m \
  --cap-drop=ALL --security-opt=no-new-privileges --pids-limit=64 --memory=256m \
  ghcr.io/agustingianni/honk --demo
```

Connect to a real server, keeping the Log and state in a named volume:

```sh
docker run -it --rm --read-only --tmpfs /tmp:exec,size=32m \
  --cap-drop=ALL --security-opt=no-new-privileges --pids-limit=64 --memory=512m \
  -v honk:/home/nonroot \
  ghcr.io/agustingianni/honk --nick yournick ircs://irc.libera.chat/#libera
```

Compose fits a setup kept for daily use. `docker compose run --rm honk`
attaches the terminal; `docker compose up` does not suit an interactive
program. The file below passed `docker compose config`, but I did not run
honk with it:

```yaml
services:
  honk:
    image: ghcr.io/agustingianni/honk:0.3
    stdin_open: true
    tty: true
    read_only: true
    tmpfs:
      - /tmp:exec,size=32m
    cap_drop: [ALL]
    security_opt: ["no-new-privileges:true"]
    pids_limit: 64
    mem_limit: 512m
    volumes:
      - honk:/home/nonroot
volumes:
  honk:
```

## Docker Desktop on Windows

I had no Windows machine, so this section is what follows from the tests
above, not a test on Windows.

- Use `docker run -it` from PowerShell in Windows Terminal. Docker Desktop runs
  Linux containers in WSL 2, so the image is the same as on Linux.
- Do not pass `-e TERM` on Windows. PowerShell does not set `TERM`, and `-e
  NAME` with no value unsets the name in the container ("the variable is unset
  in the container", https://docs.docker.com/reference/cli/docker/container/run/).
  Measured: with `TERM` unset on the host, `-e TERM` removed the image's
  `TERM=xterm-256color`. On macOS and Linux, `-e TERM -e COLORTERM` passes the
  real values.
- Windows Terminal sets `WT_SESSION` on the host, but the container does not
  see it. For full color, add `-e COLORTERM=truecolor`.
- If boxes or symbols look wrong, `--ascii` draws only ASCII.
- honk turns on mouse reporting. To select text with the terminal, run with
  `--no-mouse`. I did not confirm how Windows Terminal passes mouse reports
  through Docker.
- Copy reaches the Windows clipboard only through OSC 52, so it depends on
  the terminal accepting OSC 52. I did not confirm Windows Terminal's
  behavior.
- Links: the container has no `DISPLAY`, so honk leaves links to the
  terminal's own click.
- Git Bash (mintty) is not a Windows console, and `docker run -it` there is
  known to need `winpty`. I could not find this in Docker's docs, so treat it
  as unconfirmed.

## Costs

| Item | Cost |
|---|---|
| `image` job | one more runner job of about 1 to 2 minutes; a 141 MB artifact kept for 1 day |
| image check in `test` | about 30 seconds per CPU: load the archive, run the demo for 6 seconds |
| `image-push` job | about 140 MB upload on the first tag, then only manifests for the other two tags |
| ghcr.io storage and traffic | free for public packages (billing page above) |
| `publish` waits for the image | a ghcr.io outage holds the release as a draft until the job is run again |
| Base digest pin | one Dependabot PR when Debian updates the base, after a 7-day wait |
| Reproducible build | the `created` label and annotation show the commit time, not the build time |
| No BuildKit SBOM | scanners that read SBOMs from the registry, such as Docker Scout, see nothing |
| `latest` and `0.3` move | re-running an old release's workflow would move them back to that release |
| `/tmp:exec` | a writable exec folder in the container; the image already has a JavaScript runtime, so it adds little risk |
| Actions within the cooldown | `sigstore/cosign-installer` v4.1.4 (2026-11-24) and `anchore/sbom-action` v0.24.4 (2026-11-23) are under 7 days old, so the cooldown would hold them back; the recommended setup uses neither |

## Recommended setup

### Action versions

From `gh api repos/<owner>/<repo>/releases/latest` and
`gh api repos/<owner>/<repo>/commits/<tag>` on 2026-12-01:

| Action | Tag | Commit |
|---|---|---|
| `actions/checkout` | v7.0.1 | `3d3c42e5aac5ba805825da76410c181273ba90b1` |
| `actions/download-artifact` | v8.0.2 | `9000827ccba6bdab643e8b6fd33ac0654aef8333` |
| `actions/upload-artifact` | v7.0.2 | `cf430e030ddbb5b0abf93d22962f4752f3646cd9` (as in the workflow) |
| `actions/attest-build-provenance` | v4.2.2 | `4d101475d8b20a2381f78447822ac1eab6504dd8` |
| `actions/attest` | v4.2.2 | `1e69f48acb82d1966a394da916b4c1698aa569d6` |
| `docker/metadata-action` | v6.2.0 | `dc802804100637a589fabce1cb79ff13a1411302` |
| `docker/setup-buildx-action` | v4.4.1 | `f87e5991a6d7451dcb8d9637bfbc97413f497069` |
| `docker/build-push-action` | v7.4.0 | `c3c9e263c25d99ce0380d002d59b67737d91b0dc` |
| `docker/login-action` | v4.8.0 | `8aa5831fb8d48d8f76594c7ddde61ae58019f550` (not needed with skopeo) |
| `docker/setup-qemu-action` | v4.4.0 | `99012661954931238ded8c8b007157a8430204e1` (not needed) |
| `sigstore/cosign-installer` | v4.1.4 | `881c63bd87e38389154debd8331404ce7ca8a3ab` (optional) |

Base image digest of `gcr.io/distroless/base-nossl-debian13:nonroot` that day:
`sha256:4006ac92504be607b70de01d1f64f38288c69fcd8faa820f6d3aed266ea32ac5`.

### Dockerfile

At the repository root. This exact file (with the binaries from that day in
`dist/docker/`) was built and run with all the flags above, on arm64 natively
and on amd64 under emulation.

```dockerfile
# The honk image: a release binary on a distroless base, for `docker run -it`.
# The release workflow builds it from the tested binaries. See
# docs/research/docker-image.md.
FROM gcr.io/distroless/base-nossl-debian13:nonroot@sha256:4006ac92504be607b70de01d1f64f38288c69fcd8faa820f6d3aed266ea32ac5
# amd64 or arm64. The workflow puts each binary in dist/docker/<arch>/honk.
ARG TARGETARCH
# Owned by root and not writable: honk can't replace itself.
COPY --chmod=0555 dist/docker/${TARGETARCH}/honk /usr/local/bin/honk
# HOME is set for any --user, so the config, Log and state always go under it.
# A new image comes with each release, so honk's own update check is off.
ENV HOME=/home/nonroot \
    HONK_NO_UPDATE_CHECK=1 \
    TERM=xterm-256color
USER 65532:65532
WORKDIR /home/nonroot
ENTRYPOINT ["/usr/local/bin/honk"]
```

### Jobs for release-please.yml

I tested the `buildx` and `skopeo` commands these steps run, but not the
workflow itself. The new `image` job goes after `build`:

```yaml
  # Puts the Linux binaries into a Docker image for amd64 and arm64. It runs
  # BuildKit, which is third-party build code, so it gets read access only.
  # The image leaves as an OCI archive; image-push pushes it unchanged.
  image:
    name: Build the Docker image
    needs: [release-please, build]
    runs-on: ubuntu-latest
    timeout-minutes: 15
    permissions:
      contents: read # check out the Dockerfile; metadata-action reads the repository
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          ref: ${{ needs.release-please.outputs.tag_name }}
          persist-credentials: false
      - uses: actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333 # v8.0.2
        with:
          name: binaries
          path: dist
      # Docker calls the CPUs amd64 and arm64. The Dockerfile copies
      # dist/docker/<TARGETARCH>/honk.
      - run: |
          mkdir -p dist/docker/amd64 dist/docker/arm64
          gzip -dc dist/honk-linux-x64.gz > dist/docker/amd64/honk
          gzip -dc dist/honk-linux-arm64.gz > dist/docker/arm64/honk
      # The commit time for every timestamp, so the same commit gives the same image.
      - run: echo "SOURCE_DATE_EPOCH=$(git log -1 --pretty=%ct)" >> "$GITHUB_ENV"
      - id: meta
        uses: docker/metadata-action@dc802804100637a589fabce1cb79ff13a1411302 # v6.2.0
        env:
          # GitHub reads the description of a multi-CPU image from the index.
          DOCKER_METADATA_ANNOTATIONS_LEVELS: manifest,index
        with:
          images: ghcr.io/${{ github.repository }}
          tags: type=semver,pattern={{version}},value=${{ needs.release-please.outputs.tag_name }}
          labels: |
            org.opencontainers.image.created={{commit_date 'YYYY-MM-DDTHH:mm:ss.SSS[Z]'}}
          annotations: |
            org.opencontainers.image.created={{commit_date 'YYYY-MM-DDTHH:mm:ss.SSS[Z]'}}
      - uses: docker/setup-buildx-action@f87e5991a6d7451dcb8d9637bfbc97413f497069 # v4.4.1
      - uses: docker/build-push-action@c3c9e263c25d99ce0380d002d59b67737d91b0dc # v7.4.0
        with:
          context: . # the checkout and dist/, not the Git URL (the action's default)
          platforms: linux/amd64,linux/arm64
          labels: ${{ steps.meta.outputs.labels }}
          annotations: ${{ steps.meta.outputs.annotations }}
          # The attestation in image-push is signed; BuildKit's is not, and
          # it would change the digest on every run.
          provenance: false
          sbom: false
          outputs: type=oci,dest=honk-image.tar,rewrite-timestamp=true
      - uses: actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2
        with:
          name: image
          path: honk-image.tar
          if-no-files-found: error
          retention-days: 1
```

The `test` job then needs the image too, and gets two more steps:

```yaml
  test:
    name: Test on Linux (${{ matrix.platform }})
    needs: [release-please, build, image]
    # ... as now ...
    steps:
      # ... checkout, download binaries, test-linux.sh as now ...
      - uses: actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333 # v8.0.2
        with:
          name: image
      # The image that image-push will push, for this runner's CPU, with the
      # flags the README recommends. The demo must keep running until
      # docker stop, show #honk, and then exit 0.
      - name: Test the Docker image
        run: |
          skopeo copy oci-archive:honk-image.tar docker-daemon:honk-test:latest
          id=$(docker run -d -t --network=none --read-only --tmpfs /tmp:exec,size=32m \
            --cap-drop=ALL --security-opt=no-new-privileges --pids-limit=64 --memory=256m \
            honk-test:latest --demo)
          sleep 6
          test "$(docker inspect -f '{{.State.Running}}' "$id")" = true
          docker logs "$id" | grep -q '#honk'
          docker stop -t 5 "$id"
          test "$(docker inspect -f '{{.State.ExitCode}}' "$id")" = 0
```

The push job runs no build code:

```yaml
  # Runs no third-party build code. It pushes the tested image archive to
  # ghcr.io unchanged, under each tag, and signs it.
  image-push:
    name: Push and attest the Docker image
    needs: [release-please, image, test]
    runs-on: ubuntu-latest
    timeout-minutes: 10
    permissions:
      packages: write # push the image to ghcr.io
      id-token: write # get the OIDC token that signs the attestation
      attestations: write # store the attestation
    env:
      IMAGE: ghcr.io/${{ github.repository }}
      TAG: ${{ needs.release-please.outputs.tag_name }}
    steps:
      - uses: actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333 # v8.0.2
        with:
          name: image
      # skopeo is on the runner. --preserve-digests fails rather than change
      # the bytes, so the tags point at the image the test job ran.
      - id: push
        run: |
          echo "$GH_TOKEN" | skopeo login ghcr.io -u "$GITHUB_ACTOR" --password-stdin
          version=${TAG#v}     # v0.3.0 -> 0.3.0
          minor=${version%.*}  # 0.3.0 -> 0.3
          for tag in "$version" "$minor" latest; do
            skopeo copy --all --preserve-digests --retry-times 3 \
              oci-archive:honk-image.tar "docker://$IMAGE:$tag"
          done
          digest=$(tar -xOf honk-image.tar index.json | jq -r '.manifests[0].digest')
          echo "digest=$digest" >> "$GITHUB_OUTPUT"
        env:
          GH_TOKEN: ${{ github.token }}
      - uses: actions/attest-build-provenance@4d101475d8b20a2381f78447822ac1eab6504dd8 # v4.2.2
        with:
          subject-name: ${{ env.IMAGE }}
          subject-digest: ${{ steps.push.outputs.digest }}
          push-to-registry: true
          create-storage-record: false # only for repositories an organization owns
```

And `publish` waits for it:

```yaml
  publish:
    name: Attest and publish
    needs: [release-please, build, test, image-push]
```

After the first release: open the package page on GitHub, make it public, and
add the `docker` entry to `.github/dependabot.yml` (see
[Pinning the base](#pinning-the-base-and-keeping-it-fresh)).

### Verify commands

```sh
# The image was built by honk's release workflow.
gh attestation verify oci://ghcr.io/agustingianni/honk:0.3.0 \
  --repo agustingianni/honk \
  --signer-workflow agustingianni/honk/.github/workflows/release-please.yml

# The binary inside is the attested release binary.
id=$(docker create ghcr.io/agustingianni/honk:0.3.0)
docker cp "$id":/usr/local/bin/honk ./honk-from-image
docker rm "$id"
gh attestation verify ./honk-from-image --repo agustingianni/honk

# Run by digest, so later pulls get exactly the verified image.
docker buildx imagetools inspect ghcr.io/agustingianni/honk:0.3.0 --format '{{json .Manifest.Digest}}'
```

### docker run

Try the demo:

```sh
docker run -it --rm --network=none --read-only --tmpfs /tmp:exec,size=32m \
  --cap-drop=ALL --security-opt=no-new-privileges --pids-limit=64 --memory=256m \
  ghcr.io/agustingianni/honk --demo
```

Connect to a real server:

```sh
docker run -it --rm --read-only --tmpfs /tmp:exec,size=32m \
  --cap-drop=ALL --security-opt=no-new-privileges --pids-limit=64 --memory=512m \
  -v honk:/home/nonroot \
  ghcr.io/agustingianni/honk --nick yournick ircs://irc.libera.chat/#libera
```

On Windows, add `-e COLORTERM=truecolor` to either line for full color.
