# ZNC 1.9.1 (official image) with the third-party playback module built in.
# playback.cpp is jpnurmi/znc-playback at commit 8dd128b (2020-05-10).
FROM znc:1.9.1
COPY playback.cpp /build/playback.cpp
RUN cd /build && /opt/znc/bin/znc-buildmod playback.cpp && cp playback.so /opt/znc/lib/znc/ && rm -rf /build
# Copy the lab config into the data dir on every start, so each start is
# clean. ZNC rewrites znc.conf itself, so it cannot be a read-only mount.
COPY 10-seed-config.sh /startup-sequence/10-seed-config.sh
