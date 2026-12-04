# cntlm, the helper honk names for a proxy that wants NTLM (#538). It logs in to
# squid-ntlm for honk, which then uses cntlm as a plain HTTP proxy.
# Squid's ntlm_fake_auth sends no target info block, so NTLMv2 ("Auth NTLMv2")
# fails against it with "No target info block. Cannot do NTLMv2!". A real Windows
# domain proxy sends one; here cntlm uses NTLM ("Auth NT").
FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends cntlm && rm -rf /var/lib/apt/lists/* \
 && printf 'Username alice\nDomain LAB\nPassword s3cret\nAuth NT\nProxy squid-ntlm:3128\nListen 0.0.0.0:3128\nGateway yes\n' > /etc/cntlm.conf
EXPOSE 3128
CMD ["cntlm", "-f", "-c", "/etc/cntlm.conf"]
