#!/usr/bin/env bash
# rbw.sh: the guarded, isolated rbw-ng wrapper. Every call runs rbw with a
# private HOME, XDG dirs, RBW_PROFILE=pmtest and no terminal. The guard
# refuses a call unless T is under the test folder, the profile is pmtest,
# and the profile's base_url is the container URL on 127.0.0.1.
#
# Verbs:
#   setup            write base_url and email into the pmtest profile
#   login            set the config if needed, then log in with stdin password
#   unlock           unlock with the stdin password
#   sync             sync the vault
#   <any rbw args>   forward to rbw (for example: item get <ID>)
set -euo pipefail
# shellcheck source-path=SCRIPTDIR
# shellcheck source=common.sh
source "$(dirname -- "$(readlink -f -- "${BASH_SOURCE[0]}")")/common.sh"
resolve_rbw

PROFILE=pmtest
CFG=$T/home/.config/rbw-pmtest/config.json
ISO_PATH="$(dirname -- "$RBW_BIN"):/run/current-system/sw/bin:/usr/local/bin:/usr/bin:/bin"

vault_url()   { [[ -s $T/vault-url ]] || die "no $T/vault-url (run start.sh)"; cat "$T/vault-url"; }
vault_email() { [[ -s $T/email ]]     || die "no $T/email (run start.sh)"; cat "$T/email"; }
master_file() { [[ -s $T/master ]]    || die "no $T/master (run start.sh)"; printf '%s' "$T/master"; }

# rbw_iso runs rbw with the fully isolated environment.
rbw_iso() {
  env -i \
    HOME="$T/home" \
    XDG_RUNTIME_DIR="$T/run" \
    XDG_CONFIG_HOME="$T/home/.config" \
    XDG_CACHE_HOME="$T/home/.cache" \
    XDG_DATA_HOME="$T/home/.local/share" \
    RBW_PROFILE="$PROFILE" \
    PATH="$ISO_PATH" \
    RBW_NONINTERACTIVE=1 \
    RBW_ERROR_FORMAT=json \
    "$RBW_BIN" "$@"
}

guard_loopback() {
  local url=$1
  [[ $url =~ ^http://127\.0\.0\.1:[0-9]+$ ]] \
    || die "refusing: vault URL is not http://127.0.0.1:PORT: $url"
}

# guard_config refuses a call unless the pmtest profile points at the
# container URL. The base_url is read from the profile config file, never
# from the operator's real vault.
guard_config() {
  local want base
  want=$(vault_url)
  guard_loopback "$want"
  [[ -f $CFG ]] || die "no pmtest profile config ($CFG); run: rbw.sh login"
  base=$(jq -r '.base_url // empty' "$CFG")
  [[ ${base%/} == "${want%/}" ]] \
    || die "refusing: base_url '${base}' is not the container URL '${want}'"
  guard_loopback "$base"
}

# ensure_config writes base_url and email only when they differ, because any
# config change stops a running agent.
ensure_config() {
  local want_url want_email cur_url cur_email
  want_url=$(vault_url)
  want_email=$(vault_email)
  guard_loopback "$want_url"
  mkdir -p "$T/home/.config" "$T/home/.cache" "$T/home/.local/share" "$T/run"
  chmod 700 "$T/home" "$T/run" 2>/dev/null || true
  cur_url=
  cur_email=
  if [[ -f $CFG ]]; then
    cur_url=$(jq -r '.base_url // empty' "$CFG")
    cur_email=$(jq -r '.email // empty' "$CFG")
  fi
  if [[ ${cur_url%/} != "${want_url%/}" ]]; then
    rbw_iso config set base_url "$want_url" >/dev/null
  fi
  if [[ $cur_email != "$want_email" ]]; then
    rbw_iso config set email "$want_email" >/dev/null
  fi
}

# The profile must be pmtest. The caller may not point the wrapper elsewhere.
[[ -z ${RBW_PROFILE:-} || ${RBW_PROFILE} == "$PROFILE" ]] \
  || die "refusing: RBW_PROFILE must be $PROFILE"

cmd=${1:-}
case $cmd in
  setup)
    ensure_config
    guard_config
    ;;
  login)
    ensure_config
    guard_config
    rbw_iso login --password-stdin <"$(master_file)"
    ;;
  unlock)
    ensure_config
    guard_config
    rbw_iso unlock --password-stdin <"$(master_file)"
    ;;
  stop-agent)
    ensure_config
    guard_config
    rbw_iso stop-agent
    ;;
  sync)
    guard_config
    rbw_iso sync
    ;;
  "")
    die "usage: rbw.sh setup|login|unlock|sync|stop-agent|<rbw args...>"
    ;;
  *)
    guard_config
    rbw_iso "$@"
    ;;
esac
