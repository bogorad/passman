#!/usr/bin/env bash
# chrome.sh [URL]: stage 2. Start Chromium (system path) in the running
# headless Sway session with the packaged extension from T/extension, a test
# profile under T/home/.config/chromium whose NativeMessagingHosts manifest
# points to chrome-bridge, and a loopback web server (Go, tools/staticd) for
# the fixture pages on 127.0.0.1:8080. CHROME_SCHEME=light|dark sets the
# preferred color scheme (default: browser default). CHROME_EXTRA_ARGS adds
# flags (word split). PIDs go to T/run.pids (stop.sh).
set -euo pipefail
# shellcheck source=common.sh
source "$(dirname -- "$(readlink -f -- "${BASH_SOURCE[0]}")")/common.sh"
# shellcheck source=gotool.sh
source "$HARNESS_DIR/bin/gotool.sh"
url=${1:-http://127.0.0.1:8080/login.html}
[[ -f $T/extension/manifest.json ]] || die "no $T/extension (run start.sh first)"
[[ -S $T/run/passman/native.sock ]] || die "stack is not running"
prof=$T/home/.config/chromium
launcher=$T/bin/chrome-bridge
mkdir -p "$T/bin"
printf '#!/usr/bin/env bash\nset -euo pipefail\nexport PASSMAN_LIVETEST=%q\nexec %q "$@"\n' "$T" "$HARNESS_DIR/bin/chrome-bridge" >"$launcher"
chmod 755 "$launcher"
mkdir -p "$prof/NativeMessagingHosts" || exit 1
jq -n --arg p "$T/bin/chrome-bridge" --arg o "$EXT_ORIGIN" \
  '{name: "com.kx71.passsman", description: "Passman native host (livetest)", path: $p, type: "stdio", allowed_origins: [$o]}' \
  >"$prof/NativeMessagingHosts/com.kx71.passsman.json" || exit 1
build_tool staticd || die "staticd build failed"
if ! pgrep -u "$(id -u)" -x staticd >/dev/null; then
  run_iso setsid "$T/bin/staticd" 127.0.0.1:8080 "$HARNESS_DIR/fixtures/www" >"$T/logs/www.log" 2>&1 </dev/null &
  printf 'www %s\n' "$!" >>"$PIDS"
fi
scheme=()
case ${CHROME_SCHEME-} in
  light) scheme=(--blink-settings=preferredColorScheme=1) ;;
  dark) scheme=(--blink-settings=preferredColorScheme=0 --force-dark-mode) ;;
  '') ;;
  *) die "CHROME_SCHEME must be light or dark" ;;
esac
# shellcheck disable=SC2086 # CHROME_EXTRA_ARGS is a word-split flag list
run_iso setsid chromium --ozone-platform=wayland --user-data-dir="$prof" --no-first-run \
  --no-default-browser-check --password-store=basic --disable-features=AutofillServerCommunication \
  "${scheme[@]}" ${CHROME_EXTRA_ARGS-} --disable-extensions-except="$T/extension" --load-extension="$T/extension" "$url" \
  >"$T/logs/chrome.log" 2>&1 </dev/null &
printf 'chrome %s\n' "$!" >>"$PIDS"
printf 'chrome started (scheme: %s); log %s\n' "${CHROME_SCHEME:-default}" "$T/logs/chrome.log"
