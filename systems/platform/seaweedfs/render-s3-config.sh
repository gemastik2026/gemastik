#!/bin/sh
set -eu

: "${STORAGE_ACCESS_KEY:?STORAGE_ACCESS_KEY is required}"
: "${STORAGE_SECRET_KEY:?STORAGE_SECRET_KEY is required}"

sed \
  -e "s|__ACCESS_KEY__|${STORAGE_ACCESS_KEY}|g" \
  -e "s|__SECRET_KEY__|${STORAGE_SECRET_KEY}|g" \
  /etc/seaweedfs/s3.json.template > /tmp/s3.json

exec weed s3 \
  -config=/tmp/s3.json \
  -filer=platform-seaweedfs:8888 \
  -port=8333 \
  -ip.bind=0.0.0.0
