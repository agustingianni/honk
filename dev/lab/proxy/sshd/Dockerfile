# sshd for ssh -D: user lab, key login only, TCP forwarding on. Alpine's sshd_config
# says "AllowTcpForwarding no", and sshd takes the first value, so the old lines go.
FROM alpine:3.21
RUN apk add --no-cache openssh \
 && adduser -D -s /bin/sh lab && passwd -u lab \
 && ssh-keygen -A \
 && sed -i -E '/^#?(AllowTcpForwarding|PasswordAuthentication|PermitRootLogin)\b/d' /etc/ssh/sshd_config \
 && printf 'PasswordAuthentication no\nAllowTcpForwarding yes\nPermitRootLogin no\n' >> /etc/ssh/sshd_config
CMD ["/bin/sh", "-c", "install -o lab -m 700 -d /home/lab/.ssh && install -o lab -m 600 /key.pub /home/lab/.ssh/authorized_keys && exec /usr/sbin/sshd -D -e"]
