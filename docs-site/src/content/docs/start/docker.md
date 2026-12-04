---
title: Run with Docker
description: Run honk in a container on any OS, Windows included.
---

From 0.3.0 on, each release is also a Docker image for amd64 and arm64, at
`ghcr.io/agustingianni/honk`. Nothing is installed, so it is a quick way to try
honk, and the way to run it on Windows (with Docker Desktop).

Try the demo, with made-up networks and people:

```sh
docker run -it --rm ghcr.io/agustingianni/honk --demo
```

Connect to a real server. Without `--nick`, your nick is `guest`. The `honk`
volume keeps your config, Log and state between runs:

```sh
docker run -it --rm -v honk:/home/nonroot \
  ghcr.io/agustingianni/honk --nick yournick ircs://irc.libera.chat/#libera
```

The image runs as a user without root (65532), and has no shell and no package
manager: only honk, its renderer library and the C library, on Google's
[distroless](https://github.com/GoogleContainerTools/distroless) base. honk's
update check is off; to upgrade, pull the image again. In Windows Terminal, add
`-e COLORTERM=truecolor` for full color.

To limit the container further, add these flags. honk works with all of them,
and the release tests the image with them:

```sh
docker run -it --rm --read-only --cap-drop=ALL --security-opt=no-new-privileges \
  --pids-limit=64 --memory=512m -v honk:/home/nonroot \
  ghcr.io/agustingianni/honk --nick yournick ircs://irc.libera.chat/#libera
```

- `--read-only`: honk cannot change any file in the image. It writes only to
  the `honk` volume.
- `--cap-drop=ALL` and `--security-opt=no-new-privileges`: honk gets no Linux
  capabilities and cannot gain any.
- `--pids-limit` and `--memory`: a ceiling on threads and memory. honk uses
  about 55 MB and 16 threads.
- For the demo, add `--network=none` too, since it never connects anywhere.

To check that the image was built by this repo's release workflow:

```sh
gh attestation verify oci://ghcr.io/agustingianni/honk:0.3.0 -R agustingianni/honk
```

The tags are the version (`0.3.0`), the newest patch of a minor version
(`0.3`), and `latest`.
