#!/usr/bin/env bash
# dux-log.sh [LINES] [REGEX]: tail of the Dux log (T/logs/dux.log), optionally
# filtered (case-insensitive extended regex) before the tail.
set -euo pipefail
# shellcheck source=common.sh
source "$(dirname -- "$(readlink -f -- "${BASH_SOURCE[0]}")")/common.sh"
n=${1:-60}
[[ $n =~ ^[0-9]+$ ]] || die "usage: dux-log.sh [LINES] [REGEX]"
if [[ -n ${2-} ]]; then
  grep -a -i -E -- "$2" "$T/logs/dux.log" | tail -n "$n" || true
else
  tail -n "$n" "$T/logs/dux.log"
fi
