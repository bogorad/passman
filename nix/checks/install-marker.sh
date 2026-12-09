#!/usr/bin/env bash
# A check derivation only needs an output path; the build phase did the work.
set -euo pipefail

mkdir -p "$out"
printf 'ok\n' > "$out/ok"
