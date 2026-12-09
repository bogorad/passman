#!/usr/bin/env bash
# Copy the Dux plugin without its tests and README, then replace the two
# command placeholders with the absolute packaged paths.
set -euo pipefail

mkdir -p "$out"
cp -R "$src"/. "$out"/
chmod -R u+w "$out"
rm -rf "$out/tests" "$out/README.md"

substituteInPlace "$out/PassmanService.qml" \
  --replace-fail '__DMS_RBW_COMMAND__' "$rbwCommand" \
  --replace-fail '__DMS_WL_COPY_COMMAND__' "$wlCopyCommand"
