#!/usr/bin/env bash
# key.sh WTYPE-ARGS...: send keys to the headless session with wtype.
# Examples: key.sh 000000   key.sh -k Return   key.sh -k Escape
set -euo pipefail
# shellcheck source=common.sh
source "$(dirname -- "$(readlink -f -- "${BASH_SOURCE[0]}")")/common.sh"
[[ $# -ge 1 ]] || die "usage: key.sh WTYPE-ARGS..."
run_iso wtype "$@"
