FROM alpine:3.22.1
RUN apk add --no-cache openssh-client netcat-openbsd \
 && addgroup -S -g 10003 tunnel \
 && adduser -S -D -H -u 10003 -G tunnel tunnel
COPY entrypoint.sh /usr/local/bin/entrypoint.sh
RUN chmod 0755 /usr/local/bin/entrypoint.sh
USER 10003:10003
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
