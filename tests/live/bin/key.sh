#!/usr/bin/env bash
# key.sh WTYPE-ARGS...: send keys to the headless session with wtype.
#
# Every call starts a fresh virtual keyboard, and the compositor often drops
# the first key while it registers that device. Each call therefore sleeps
# 50 ms before the real keys (wtype -s TIME is in milliseconds and runs before
# the following options), which lets the compositor finish registering the
# device. Do not tap a modifier key to warm up: a Shift press/release can leave
# a modifier latched and break a following Ctrl chord.
#
# Examples:
#   key.sh 000000                          # type text
#   key.sh -k Return    key.sh -k Escape   # a named key
#   key.sh -M ctrl -k l -m ctrl            # Ctrl+L (lock)
#   key.sh -M ctrl -k a -m ctrl            # Ctrl+A (select all)
#
# Always use the -M MOD -k KEY -m MOD form for chords: a bare -k ctrl does not
# hold the modifier, so the following key arrives without Ctrl.
#
# Each call is a new virtual keyboard, and creating one can drop the current
# selection in the focused field. Put a Ctrl chord and the keys it affects in
# the SAME call, for example:
#   key.sh -M ctrl -k a -m ctrl "replacement"   # select all, then type
#   key.sh -M ctrl -k a -m ctrl -k BackSpace    # select all, then delete
# Plain text typed over several calls still appends correctly (the -s 50 warm
# up keeps the first key of each call).
set -euo pipefail
# shellcheck source=common.sh
source "$(dirname -- "$(readlink -f -- "${BASH_SOURCE[0]}")")/common.sh"
[[ $# -ge 1 ]] || die "usage: key.sh WTYPE-ARGS..."
run_iso wtype -s 50 "$@"
