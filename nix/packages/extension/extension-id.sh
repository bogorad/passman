#!/usr/bin/env bash
# Compute the stable Chrome extension ID from the manifest `key`: SHA-256 of
# the DER public key, first 32 hex characters, then each hex digit 0-f is
# mapped to a-p. The argument is the base64 `key` value from the manifest.
set -euo pipefail

if [ "$#" -ne 1 ]; then
  echo "usage: extension-id.sh <base64-key>" >&2
  exit 2
fi

printf '%s' "$1" \
  | base64 -d \
  | openssl dgst -sha256 -hex \
  | sed 's/^.* //' \
  | cut -c1-32 \
  | tr '0-9a-f' 'a-p'
