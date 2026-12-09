#!/usr/bin/env bash
# stop.sh: stop and remove the container, stop the tlsproxy and the pmtest
# rbw-agent under T, delete T, then prove that nothing is left.
set -euo pipefail
# shellcheck source-path=SCRIPTDIR
# shellcheck source=common.sh
source "$(dirname -- "$(readlink -f -- "${BASH_SOURCE[0]}")")/common.sh"

if [[ ! -d $T ]]; then
  printf 'stop: no work dir %s; nothing to stop\n' "$T"
  exit 0
fi

NAME=$(cat "$T/container-name" 2>/dev/null || true)
if [[ -n $NAME ]]; then
  if podman container exists "$NAME" 2>/dev/null; then
    printf 'stop: removing container %s\n' "$NAME"
    podman rm -f "$NAME" >/dev/null 2>&1 || true
  fi
fi

# tlsproxy
if [[ -s $T/run.pids ]]; then
  while read -r _ pid; do
    [[ $pid =~ ^[0-9]+$ ]] || continue
    kill -TERM "$pid" 2>/dev/null || true
  done <"$T/run.pids"
fi
pkill -f "$T/bin/tlsproxy" 2>/dev/null || true

# Stop the pmtest rbw-agent. It sets itself non-dumpable, so it can't be
# found by its environment. Ask it to stop through its own profile, and
# also kill the PID in the profile's runtime pidfile.
rbw_candidate=${RBW_BIN:-$(command -v rbw 2>/dev/null || true)}
if [[ -n $rbw_candidate && -x $rbw_candidate ]]; then
  RBW_BIN=$rbw_candidate export RBW_BIN
  "$VAULT_E2E_DIR/bin/rbw.sh" stop-agent >/dev/null 2>&1 || true
fi
while IFS= read -r pidf; do
  apid=$(cat "$pidf" 2>/dev/null || true)
  if [[ $apid =~ ^[0-9]+$ ]]; then kill -TERM "$apid" 2>/dev/null || true; fi
done < <(find "$T/run" -maxdepth 3 -name pidfile 2>/dev/null)

# pmtest_agent PID: true when PID is an rbw-agent with HOME=$T/home. This is
# a fallback for an agent that is dumpable.
pmtest_agent() {
  local p=$1
  [[ -r /proc/$p/environ ]] || return 1
  tr '\0' '\n' <"/proc/$p/environ" 2>/dev/null | grep -qx "HOME=$T/home"
}

uid=$(id -u)
for p in $(pgrep -u "$uid" -x rbw-agent 2>/dev/null || true); do
  if pmtest_agent "$p"; then kill -TERM "$p" 2>/dev/null || true; fi
done
sleep 1
for p in $(pgrep -u "$uid" -x rbw-agent 2>/dev/null || true); do
  if pmtest_agent "$p"; then kill -KILL "$p" 2>/dev/null || true; fi
done

rm -rf "$T"

# Proof.
rc=0
printf 'stop: proof:\n'
if [[ -n $NAME ]] && podman container exists "$NAME" 2>/dev/null; then
  printf '  FAIL container %s still exists\n' "$NAME"; rc=1
else
  printf '  ok: container %s is gone\n' "${NAME:-<none>}"
fi
if [[ -d $T ]]; then printf '  FAIL %s still exists\n' "$T"; rc=1; else printf '  ok: %s is gone\n' "$T"; fi
left=0
for p in $(pgrep -u "$uid" -x rbw-agent 2>/dev/null || true); do
  if pmtest_agent "$p"; then left=1; fi
done
if (( left )); then printf '  FAIL a pmtest rbw-agent is left\n'; rc=1; else printf '  ok: no pmtest rbw-agent (dumpable check)\n'; fi
if pgrep -f "$T/bin/tlsproxy" >/dev/null 2>&1; then printf '  FAIL tlsproxy is left\n'; rc=1; else printf '  ok: no tlsproxy\n'; fi
printf 'stop: podman ps -a for %s: ' "${NAME:-<none>}"
if podman ps -a --filter "name=${NAME:-none}" --format '{{.Names}}' | grep -qx "${NAME:-none}"; then
  printf 'FAIL\n'; rc=1
else
  printf 'empty\n'
fi
exit "$rc"
