#!/usr/bin/env bash
# gotool.sh: sourced. build_tool NAME builds HARNESS_DIR/tools/NAME (a
# standard-library Go main) to T/bin/NAME when the binary is missing or older
# than the source. The build uses no network (GOPROXY=off).
set -euo pipefail

build_tool() {
  local name=$1 src=$HARNESS_DIR/tools/$1
  [[ -x $T/bin/$name && $T/bin/$name -nt $src/main.go ]] && return 0
  mkdir -p "$T/bin" "$T/logs"
  ( cd "$src" && GOPROXY=off go build -trimpath -o "$T/bin/$name" . ) >>"$T/logs/build.log" 2>&1 || return 1
}
