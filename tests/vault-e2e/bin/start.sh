#!/usr/bin/env bash
# start.sh: start a disposable Vaultwarden and a TLS front end under T.
#
# Vaultwarden listens on http://127.0.0.1:API_PORT and is what rbw-ng uses.
# The new Bitwarden web vault refuses a plain-http server URL, so tlsproxy
# puts the same Vaultwarden on https://127.0.0.1:TLS_PORT for the raw-CDP driver.
# There is no volume outside T. The master password and email are random and
# stay in mode-600 files under T.
set -euo pipefail
# shellcheck source-path=SCRIPTDIR
# shellcheck source=common.sh
source "$(dirname -- "$(readlink -f -- "${BASH_SOURCE[0]}")")/common.sh"

IMAGE=${VAULTWARDEN_IMAGE:-docker.io/vaultwarden/server:1.37.5}
mkdir -p "$T/home/.config" "$T/home/.cache" "$T/home/.local/share" "$T/run" "$T/logs" "$T/tmp" "$T/bin"
chmod 700 "$T/home" "$T/run"

if [[ -s $T/container-name ]] && podman container exists "$(cat "$T/container-name")" 2>/dev/null; then
  die "a vault already runs as $(cat "$T/container-name"); run stop.sh first"
fi
[[ -x $T/bin/tlsproxy || -f $VAULT_E2E_DIR/tools/tlsproxy/main.go ]] || die "no tlsproxy source"

# free_port: a port on 127.0.0.1 with no listener.
free_port() {
  local p
  for _ in $(seq 1 200); do
    p=$(( RANDOM % 30000 + 20000 ))
    if ! (exec 3<>"/dev/tcp/127.0.0.1/$p") 2>/dev/null; then printf '%s' "$p"; return 0; fi
  done
  return 1
}
API_PORT=$(free_port) || die "no free API port"
TLS_PORT=$(free_port) || die "no free TLS port"
while [[ $TLS_PORT == "$API_PORT" ]]; do TLS_PORT=$(free_port) || die "no free TLS port"; done

# Random synthetic identity. The master password is never printed.
umask 077
if [[ ! -s $T/master ]]; then od -An -N16 -tx1 /dev/urandom | tr -d ' \n' >"$T/master"; fi
if [[ ! -s $T/email ]]; then printf 'test-%s@example.invalid' "$(od -An -N6 -tx1 /dev/urandom | tr -d ' \n')" >"$T/email"; fi
chmod 600 "$T/master" "$T/email"

printf 'http://127.0.0.1:%s' "$API_PORT" >"$T/vault-url"
printf 'https://127.0.0.1:%s' "$TLS_PORT" >"$T/web-url"
printf '%s' "$API_PORT" >"$T/api-port"
printf '%s' "$TLS_PORT" >"$T/tls-port"

NAME="pm-vault-e2e-$(od -An -N4 -tx1 /dev/urandom | tr -d ' \n')"
printf '%s' "$NAME" >"$T/container-name"

printf '[start] pulling/starting %s as %s\n' "$IMAGE" "$NAME"
podman run -d --name "$NAME" \
  -p "127.0.0.1:$API_PORT:80" \
  -e I_REALLY_WANT_VOLATILE_STORAGE=true \
  -e SIGNUPS_ALLOWED=true \
  -e DOMAIN="https://127.0.0.1:$TLS_PORT" \
  "$IMAGE" >/dev/null
CID=$(podman inspect --format '{{.Id}}' "$NAME")
printf '%s' "$CID" >"$T/container-id"
podman image inspect --format '{{.RepoTags}} {{index .RepoDigests 0}}' "$IMAGE" >"$T/image.txt"

# Wait for Vaultwarden itself.
ok=0
for _ in $(seq 1 90); do
  if curl -fsS "http://127.0.0.1:$API_PORT/alive" >/dev/null 2>&1; then ok=1; break; fi
  sleep 1
done
(( ok )) || { podman logs --tail 50 "$NAME" >&2 || true; die "Vaultwarden did not answer"; }

# Build and start the TLS front end.
printf '[start] building tlsproxy\n'
( cd "$VAULT_E2E_DIR/tools/tlsproxy" && GOPROXY=off go build -trimpath -o "$T/bin/tlsproxy" main.go ) \
  || die "go build of tlsproxy failed"
: >"$T/run.pids"
"$T/bin/tlsproxy" -listen "127.0.0.1:$TLS_PORT" -target "http://127.0.0.1:$API_PORT" \
  -cert "$T/tls-cert.pem" >>"$T/logs/tlsproxy.log" 2>&1 &
printf 'tlsproxy %s\n' "$!" >>"$T/run.pids"

ok=0
for _ in $(seq 1 60); do
  if curl -fsSk "https://127.0.0.1:$TLS_PORT/alive" >/dev/null 2>&1; then ok=1; break; fi
  sleep 1
done
(( ok )) || { cat "$T/logs/tlsproxy.log" >&2 || true; die "tlsproxy did not answer"; }

printf '[start] vault URL: %s\n' "$(cat "$T/vault-url")"
printf '[start] web URL:   %s\n' "$(cat "$T/web-url")"
printf '[start] image:     %s\n' "$(cat "$T/image.txt")"
printf '[start] Next: register, then bin/rbw.sh login, then bin/write-tests.sh\n'
