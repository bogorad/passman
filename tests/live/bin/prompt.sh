#!/usr/bin/env bash
# prompt.sh [promptclient flags]: cause one Dux fill approval prompt.
# Runs promptclient, which starts the real relay passsman-bridge (via nsjoin, in
# the broker namespaces, see nsjoin) with the extension origin as argv[1], like
# Chrome, and sends native-associate, native-match and native-approve on its
# stdin. Flags (see promptclient -h):
#   -url URL (default https://www.example.com/login)  -item NAME
#   -match-only  -release=false  -filled=false  -timeout 120s
# Output: one JSON line per step. Exit 0 approved, 3 not approved.
set -euo pipefail
# shellcheck source=common.sh
source "$(dirname -- "$(readlink -f -- "${BASH_SOURCE[0]}")")/common.sh"
[[ -S $T/run/passman/native.sock ]] || die "broker is not running"
run_iso "$T/bin/promptclient" -wrap "$HARNESS_DIR/bin/nsjoin" -bridge "$T/bin/passsman-bridge" -origin "$EXT_ORIGIN" "$@"
