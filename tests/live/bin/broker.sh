#!/usr/bin/env bash
# broker.sh start|stop|restart: start or stop only the broker of the running
# stack. start: systemd-socket-activate in nsrun, as start.sh does (it uses the
# private system bus and fake logind when they run). The broker log appends
# to T/logs/broker.log. The broker execs at the first connection (Dux).
set -euo pipefail
# shellcheck source=common.sh
source "$(dirname -- "$(readlink -f -- "${BASH_SOURCE[0]}")")/common.sh"
alive() { kill -0 "$1" 2>/dev/null; }

stop_broker() {
  local p
  p=$(pid_of broker)
  if [[ -n $p ]] && alive "$p"; then
    kill -TERM "$p"
    for _ in $(seq 50); do alive "$p" || break; sleep 0.2; done
    alive "$p" && kill -KILL "$p"
    printf 'broker %s stopped\n' "$p"
  fi
  rm -f "$T"/run/passman/*.sock
}

start_broker() {
  local p benv=() sysenv=() wenv=()
  p=$(pid_of broker)
  [[ -n $p ]] && alive "$p" && die "broker already runs (pid $p)"
  mapfile -t wenv < <(wayland_env) || die "no sway session"
  # BROKER_WAYLAND_DISPLAY overrides the display of the broker only (fault test).
  if [[ -n ${BROKER_WAYLAND_DISPLAY-} ]]; then
    wenv=("WAYLAND_DISPLAY=$BROKER_WAYLAND_DISPLAY" "${wenv[@]:1}")
  fi
  if [[ -S $T/run/system_bus_socket ]] && alive "$(pid_of logind)"; then
    benv=("DBUS_SYSTEM_BUS_ADDRESS=unix:path=$T/run/system_bus_socket")
    sysenv=(-E DBUS_SYSTEM_BUS_ADDRESS)
  fi
  rm -f "$T"/run/passman/*.sock
  printf '=== %s broker start\n' "$(date +%T)" >>"$T/logs/broker.log"
  (
    umask 077
    cd "$T" || exit 1
    exec env -i "${ISO_ENV[@]}" "${wenv[@]}" "${benv[@]}" "$HARNESS_DIR/bin/nsrun" systemd-socket-activate \
      -l "$T/run/passman/native.sock" -l "$T/run/passman/dux.sock" --fdname=native:dux \
      -E HOME -E USER -E LOGNAME -E PATH -E LANG -E XDG_RUNTIME_DIR -E XDG_CONFIG_HOME \
      -E XDG_DATA_HOME -E XDG_STATE_HOME -E XDG_CACHE_HOME -E DBUS_SESSION_BUS_ADDRESS \
      -E WAYLAND_DISPLAY -E PASSMAN_LIVETEST "${sysenv[@]}" \
      "$T/bin/passsman-host"
  ) >>"$T/logs/broker.log" 2>&1 </dev/null &
  p=$!
  printf 'broker %s\n' "$p" >>"$PIDS"
  for _ in $(seq 50); do [[ -S $T/run/passman/dux.sock ]] && break; sleep 0.2; done
  [[ -S $T/run/passman/dux.sock ]] || { tail -n 20 "$T/logs/broker.log"; die "broker sockets missing"; }
  chmod 0600 "$T"/run/passman/*.sock
  sleep 1
  alive "$p" || { tail -n 20 "$T/logs/broker.log"; die "broker exited"; }
  printf 'broker %s listening\n' "$p"
}

case ${1-} in
  start) start_broker ;;
  stop) stop_broker ;;
  restart) stop_broker; start_broker ;;
  *) die "usage: broker.sh start|stop|restart" ;;
esac
