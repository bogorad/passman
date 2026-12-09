#!/usr/bin/env bash
# Run the Dux protocol and structure tests against the real plugin files.
# The structure test compares dux/plugin.json with the product version in
# extension/packaging/manifest.json, so rebuild that relative layout.
set -euo pipefail

work="$(mktemp -d)"
mkdir -p "$work/dux" "$work/extension/packaging"
cp -R "$src/." "$work/dux/"
cp "$productManifest" "$work/extension/packaging/manifest.json"
chmod -R u+w "$work"

cd "$work/dux"
node tests/protocol.test.cjs
node tests/structure.test.cjs

mkdir -p "$out"
