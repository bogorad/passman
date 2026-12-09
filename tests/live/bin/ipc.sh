#!/usr/bin/env bash
# ipc.sh ARGS...: quickshell ipc to the running Dux instance.
# Examples: ipc.sh show    ipc.sh call <target> <function> [args...]
set -euo pipefail
# shellcheck source=common.sh
source "$(dirname -- "$(readlink -f -- "${BASH_SOURCE[0]}")")/common.sh"
[[ $# -ge 1 ]] || die "usage: ipc.sh show | call TARGET FUNCTION [ARGS...]"
pid=$(qs_pid) || die "Dux quickshell is not running"
run_iso qs ipc --pid "$pid" "$@"
