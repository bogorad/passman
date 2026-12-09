#!/usr/bin/env bash
# shot.sh NAME [GEOMETRY]: grim screenshot of the headless output to T/shots/NAME.png.
# GEOMETRY is grim -g format, for example "1500,0 420x60".
set -euo pipefail
# shellcheck source=common.sh
source "$(dirname -- "$(readlink -f -- "${BASH_SOURCE[0]}")")/common.sh"
[[ $# -ge 1 && $1 =~ ^[A-Za-z0-9._-]+$ ]] || die "usage: shot.sh NAME [GEOMETRY]"
mkdir -p "$T/shots" || exit 1
out=$T/shots/$1.png
if [[ -n ${2-} ]]; then
  run_iso grim -g "$2" "$out" || exit $?
else
  run_iso grim -o HEADLESS-1 "$out" || exit $?
fi
printf '%s\n' "$out"
