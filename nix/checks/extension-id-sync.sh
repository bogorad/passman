#!/usr/bin/env bash
# The committed extension ID must equal the ID computed from the manifest key.
set -euo pipefail

computed="$(bash "$extensionIdScript" "$manifestKey")"
committed="$(cat "$committedFile")"
if [ "$computed" != "$committed" ]; then
  echo "extension-id out of sync: manifest gives $computed, file has $committed" >&2
  exit 1
fi

mkdir -p "$out"
printf '%s\n' "$computed" > "$out/extension-id"
