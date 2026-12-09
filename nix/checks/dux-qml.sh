#!/usr/bin/env bash
# Run the offscreen QML keyboard and view tests.
set -euo pipefail

cd "$src"
bash tests/qml/run.sh

mkdir -p "$out"
