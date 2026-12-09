#!/usr/bin/env bash
# smoke.sh [start.sh args]: baseline smoke test of the running code.
# start -> bar locked (red) -> click icon (rbw unlock) -> yellow -> click icon
# (explorer) -> Escape -> prompt.sh + PIN 000000 by keys -> client result ->
# green -> TOTP in clipboard -> stop with proof. Shots: T/shots/smoke-*.png.
# The Passman icon position depends on the bar layout: ICON_X, ICON_Y.
set -euo pipefail
# shellcheck source=common.sh
source "$(dirname -- "$(readlink -f -- "${BASH_SOURCE[0]}")")/common.sh"
ICON_X=${ICON_X:-1796}
ICON_Y=${ICON_Y:-22}
B=$HARNESS_DIR/bin
say() { printf '\n== %s\n' "$*"; }
fails=0
check() { if "$@"; then printf 'PASS: %s\n' "$CHECK"; else printf 'FAIL: %s\n' "$CHECK"; fails=$((fails + 1)); fi; }

"$B/start.sh" "$@" || exit 1
sleep 4
say "bar, vault locked"
"$B/shot.sh" smoke-01-full-locked
"$B/shot.sh" smoke-02-bar-locked "1200,0 720x60"
say "click icon while red: runs rbw unlock"
"$B/click.sh" "$ICON_X" "$ICON_Y"
sleep 6
CHECK="fake-rbw unlock was called by Dux"; check grep -q ' unlock$' "$T/logs/fake-rbw.log"
"$B/shot.sh" smoke-03-bar-unlocked "1200,0 720x60"
say "click icon while unlocked: explorer"
"$B/click.sh" "$ICON_X" "$ICON_Y"
sleep 2.5
"$B/shot.sh" smoke-04-explorer
"$B/key.sh" -k Escape
sleep 1
say "fill prompt via relay"
"$B/prompt.sh" -item "Example Login TOTP" >"$T/logs/smoke-prompt.out" 2>&1 </dev/null &
cpid=$!
sleep 4
"$B/shot.sh" smoke-05-prompt
"$B/key.sh" 000000
sleep 0.5
"$B/shot.sh" smoke-06-prompt-pin-typed
"$B/key.sh" -k Return
crc=0
wait "$cpid" || crc=$?
cat "$T/logs/smoke-prompt.out"
CHECK="client got native-approved (exit $crc)"; check test "$crc" -eq 0
sleep 1
"$B/shot.sh" smoke-07-after-approve
"$B/shot.sh" smoke-08-bar-after-approve "1200,0 720x60"
clip=$(run_iso timeout 3 wl-paste --no-newline 2>/dev/null || true)
CHECK="TOTP code 123456 in the session clipboard"; check test "$clip" = 123456
say "broker log"
cat "$T/logs/broker.log"
if [[ -f $T/logs/fakelogind.log ]]; then cat "$T/logs/fakelogind.log"; fi
say "stop"
src=0
"$B/stop.sh" || src=$?
CHECK="stop.sh proves no process left"; check test "$src" -eq 0
printf '\nsmoke: %d failure(s)\n' "$fails"
exit $(( fails > 0 ))
