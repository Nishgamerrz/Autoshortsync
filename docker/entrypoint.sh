#!/bin/sh
set -eu
# Volume mounts replace image ownership. Initialize only the dedicated /data mount,
# then drop root before running any application code. Never recursively chown a volume.
if [ "$(id -u)" = 0 ]; then
  if [ "${DATA_DIR:-/data}" = /data ]; then
    if mkdir -p /data && chown node:node /data && chmod 700 /data; then
      echo 'Persistent directory initialized for node user.'
    else
      echo 'WARNING: /data is not writable. Fix volume ownership (UID/GID 1000:1000) in Suga.' >&2
    fi
  fi
  exec gosu node "$@"
fi
exec "$@"
