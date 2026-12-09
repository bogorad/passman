#!/usr/bin/env bash
# fakebroker.sh VERSION: stop the real broker (broker.sh stop) and serve
# T/run/passman/dux.sock with a stand-in (Go, tools/fakebroker) that sends
# hello with VERSION (Dux version-mismatch check). Log: T/logs/fakebroker.log.
# Stop it with stop.sh.
set -euo pipefail
# shellcheck source=common.sh
source "$(dirname -- "$(readlink -f -- "${BASH_SOURCE[0]}")")/common.sh"
# shellcheck source=gotool.sh
source "$HARNESS_DIR/bin/gotool.sh"
[[ $# -eq 1 ]] || die "usage: fakebroker.sh VERSION"
build_tool fakebroker || die "fakebroker build failed"
"$HARNESS_DIR/bin/broker.sh" stop
run_iso setsid "$T/bin/fakebroker" "$T/run/passman/dux.sock" "$1" \
  >"$T/logs/fakebroker.log" 2>&1 </dev/null &
printf 'fakebroker %s\n' "$!" >>"$PIDS"
sleep 1
cat "$T/logs/fakebroker.log"
