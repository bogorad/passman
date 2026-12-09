#!/usr/bin/env bash
# common.sh: sourced by the harness scripts. Sets T (the work dir), the harness
# and repository roots, the tool paths, and ISO_ENV: the full environment of
# every process the harness starts (env -i ISO_ENV ...).
set -euo pipefail

# Locate the harness folder (tests/live) from this file, then the repo root.
HARNESS_DIR=$(cd -- "$(dirname -- "$(readlink -f -- "${BASH_SOURCE[0]}")")/.." && pwd -P)
REPO_ROOT=$(cd -- "$HARNESS_DIR/../.." && pwd -P)

# Parameters: T (work dir), PASSMAN_SRC (repository root).
T=${PASSMAN_LIVETEST:-${T:-${XDG_CACHE_HOME:-$HOME/.cache}/passman-live}}
PASSMAN_SRC=${PASSMAN_SRC:-$REPO_ROOT}
export T PASSMAN_SRC PASSMAN_LIVETEST=$T

GCR=$T/gcroots
SYS=${PASSMAN_LIVE_SYS:-/run/current-system/sw/bin}
# EXT_ORIGIN is used by the sourced scripts.
EXT_ORIGIN=chrome-extension://gnedknoeakplbcecobhfcackkajkgmfh/
export EXT_ORIGIN
PIDS=$T/run.pids

ISO_PATH=$T/bin:$GCR/qs/bin:$GCR/sway/bin:$GCR/grim/bin:$GCR/wtype/bin:$GCR/wl-clipboard/bin:$SYS
ISO_ENV=(
  "HOME=$T/home"
  "USER=${USER:-$(id -un)}"
  "LOGNAME=${LOGNAME:-${USER:-$(id -un)}}"
  "PATH=$ISO_PATH"
  "LANG=C.UTF-8"
  "XDG_RUNTIME_DIR=$T/run"
  "XDG_CONFIG_HOME=$T/home/.config"
  "XDG_DATA_HOME=$T/home/.local/share"
  "XDG_STATE_HOME=$T/home/.local/state"
  "XDG_CACHE_HOME=$T/home/.cache"
  "DBUS_SESSION_BUS_ADDRESS=unix:path=$T/run/bus"
  "PASSMAN_LIVETEST=$T"
)

die() { printf '%s: %s\n' "${0##*/}" "$*" >&2; exit 1; }

# iso_path_prepend DIR: put DIR first on the PATH of ISO_ENV.
iso_path_prepend() {
  local i
  for i in "${!ISO_ENV[@]}"; do
    case ${ISO_ENV[i]} in
      PATH=*) ISO_ENV[i]="PATH=$1:${ISO_ENV[i]#PATH=}" ;;
    esac
  done
}

# wayland_env prints WAYLAND_DISPLAY and SWAYSOCK of the running headless sway.
wayland_env() {
  local w s
  w=$(find "$T/run" -maxdepth 1 -name 'wayland-[0-9]' -printf '%f\n' -quit 2>/dev/null || true)
  s=$(find "$T/run" -maxdepth 1 -name 'sway-ipc.*.sock' -printf '%f\n' -quit 2>/dev/null || true)
  [[ -n $w && -n $s ]] || return 1
  printf 'WAYLAND_DISPLAY=%s\nSWAYSOCK=%s\n' "$w" "$s"
}

# run_iso CMD...: run CMD in the isolated env plus the sway session vars.
run_iso() {
  local -a wenv=()
  mapfile -t wenv < <(wayland_env) || true
  env -i "${ISO_ENV[@]}" "${wenv[@]}" XDG_SESSION_TYPE=wayland XDG_CURRENT_DESKTOP=sway "$@"
}

pid_of() { awk -v n="$1" '$1 == n { print $2 }' "$PIDS" 2>/dev/null | tail -n 1; }

# qs_pid prints the PID of the Dux quickshell process (child of dms run).
qs_pid() {
  local p
  for p in $(pgrep -u "$(id -u)" -f 'quickshell|/qs ' 2>/dev/null || true); do
    if tr '\0' '\n' <"/proc/$p/environ" 2>/dev/null | grep -qx "HOME=$T/home"; then
      case $(readlink "/proc/$p/exe" 2>/dev/null) in
        *quickshell*) printf '%s\n' "$p"; return 0 ;;
      esac
    fi
  done
  return 1
}
