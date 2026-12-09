#!/usr/bin/env bash
# stop.sh: stop the whole stack and prove that nothing is left.
# 1. TERM the recorded PIDs (newest first), wait, then KILL.
# 2. Sweep: any process of this user whose name is one of the stack's
#    programs and whose environment, cwd or command line points into T.
# 3. Prove with pgrep that nothing is left. Exit 1 if something is.
set -euo pipefail
# shellcheck source=common.sh
source "$(dirname -- "$(readlink -f -- "${BASH_SOURCE[0]}")")/common.sh"

if [[ ! -d $T ]]; then
  printf 'stop: no work dir %s; nothing to stop\n' "$T"
  exit 0
fi

uid=$(id -u)
NAMES='^(sway|swaybg|swaymsg|\.?quickshell.*|qs|\.?qs-wrapped|passsman-.*|promptclient|wl-copy|wl-paste|\.wl-copy.*|\.wl-paste.*|systemd-socket.*|dbus-daemon|dms|\.dms-wrapped|grim|wtype|vptr|chromium|.chromium-wrap.*|chrome|chrome_crashpad.*|staticd|fakebroker|chrome-bridge|fakelogind|fake-rbw|nsrun|nsjoin|nsenter|setpriv|unshare|script)$'

in_t() { # in_t PID: true when the process belongs to this harness
  local p=$1 cwd
  [[ $p == "$$" || $p == "$PPID" ]] && return 1
  if tr '\0' '\n' <"/proc/$p/environ" 2>/dev/null | grep -qx -e "PASSMAN_LIVETEST=$T" -e "HOME=$T/home"; then return 0; fi
  cwd=$(readlink "/proc/$p/cwd" 2>/dev/null || true)
  [[ $cwd == "$T" || $cwd == "$T"/* ]] && return 0
  tr '\0' ' ' <"/proc/$p/cmdline" 2>/dev/null | grep -qF -- "$T/" && return 0
  return 1
}
harness_pids() {
  local p
  for p in $(pgrep -u "$uid" "$NAMES" 2>/dev/null || true); do in_t "$p" && printf '%s\n' "$p"; done
}
wait_gone() { # wait_gone SECONDS PID...
  local n=$(( $1 * 5 )) p any; shift
  while (( n-- > 0 )); do
    any=0
    for p in "$@"; do kill -0 "$p" 2>/dev/null && any=1; done
    (( any )) || return 0
    sleep 0.2
  done
  return 1
}

recorded=()
if [[ -s $PIDS ]]; then
  mapfile -t recorded < <(awk '{ print $2 }' "$PIDS" | tac)
fi
live=()
for p in "${recorded[@]}"; do
  if kill -0 "$p" 2>/dev/null && in_t "$p"; then live+=("$p"); fi
done
if (( ${#live[@]} )); then
  printf 'stop: TERM recorded PIDs: %s\n' "${live[*]}"
  kill -TERM "${live[@]}" 2>/dev/null || true
  wait_gone 10 "${live[@]}" || { printf 'stop: KILL recorded PIDs\n'; kill -KILL "${live[@]}" 2>/dev/null || true; wait_gone 3 "${live[@]}"; }
fi

mapfile -t rest < <(harness_pids)
if (( ${#rest[@]} )); then
  printf 'stop: sweep TERM: %s\n' "${rest[*]}"
  ps -o pid=,comm=,args= -p "$(IFS=,; printf '%s' "${rest[*]}")" 2>/dev/null || true
  kill -TERM "${rest[@]}" 2>/dev/null || true
  wait_gone 5 "${rest[@]}" || { kill -KILL "${rest[@]}" 2>/dev/null || true; wait_gone 3 "${rest[@]}"; }
fi

rm -f "$T"/run/passman/*.sock "$T"/run/wayland-* "$T"/run/sway-ipc.*.sock "$T/run/bus" "$T/env.sh"
: >"$PIDS"

mapfile -t left < <(harness_pids)
printf 'stop: proof: pgrep -u %s -a <stack names> filtered to T:\n' "$uid"
if (( ${#left[@]} )); then
  ps -o pid=,comm=,args= -p "$(IFS=,; printf '%s' "${left[*]}")"
  printf 'stop: FAIL: %d process(es) left\n' "${#left[@]}"
  exit 1
fi
printf 'stop: none left under T. For reference, same-named processes of uid %s outside T (not touched):\n' "$uid"
pgrep -u "$uid" -a "$NAMES" || printf '  (none)\n'
exit 0
