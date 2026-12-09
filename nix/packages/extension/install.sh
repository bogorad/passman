#!/usr/bin/env bash
# Install the unpacked extension folder (with its manifest and key) and the
# stable extension ID next to it.
set -euo pipefail

mkdir -p "$out"
cp -R build/extension/. "$out"/
bash "$extensionIdScript" "$manifestKey" > "$out/extension-id"
