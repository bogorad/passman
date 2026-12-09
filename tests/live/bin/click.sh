#!/usr/bin/env bash
# click.sh X Y [BUTTON]: move the pointer to X,Y and click. BUTTON: left
# (default), right, middle. click.sh move X Y: move only.
# Uses the persistent virtual pointer vptr that start.sh runs (commands on
# T/run/vptr.fifo); the headless seat has no other pointer device.
set -euo pipefail
# shellcheck source=common.sh
source "$(dirname -- "$(readlink -f -- "${BASH_SOURCE[0]}")")/common.sh"
move_only=0
if [[ ${1-} == move ]]; then move_only=1; shift; fi
[[ ${1-} =~ ^[0-9]+$ && ${2-} =~ ^[0-9]+$ ]] || die "usage: click.sh [move] X Y [left|right|middle]"
case ${3:-left} in
  left|button1) code=272 ;;
  right|button3) code=273 ;;
  middle|button2) code=274 ;;
  *) die "unknown button: $3" ;;
esac
fifo=$T/run/vptr.fifo
[[ -p $fifo ]] || die "no $fifo (is the stack running?)"
printf 'abs %d %d\n' "$1" "$2" >"$fifo" || exit $?
(( move_only )) && exit 0
sleep 0.15
printf 'press %d\n' "$code" >"$fifo" || exit $?
sleep 0.05
printf 'release %d\n' "$code" >"$fifo"
