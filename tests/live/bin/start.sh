#!/usr/bin/env bash
# start.sh [--renderer auto|pixman] [--dux dms|qs] [--logind fake|system]
#          [--clear N] [--keep-vault] [--reset-pin]
# Start the isolated Passman live-test stack under T in the background:
# private D-Bus session bus, headless Sway, passsman-host (socket activated,
# in an nsrun namespace), and Dux. PIDs go to T/run.pids. Stop with stop.sh.
# Parameters (environment): T, DUX_SHELL, PASSMAN_SRC. See README.md.
set -euo pipefail
# shellcheck source=common.sh
source "$(dirname -- "$(readlink -f -- "${BASH_SOURCE[0]}")")/common.sh"

RENDERER=auto
DUX=dms
KEEP_VAULT=0
RESET_PIN=0
LOGIND=fake
CLEAR=
while [[ $# -gt 0 ]]; do
  case $1 in
    --renderer) RENDERER=$2; shift 2 ;;
    --dux) DUX=$2; shift 2 ;;
    --keep-vault) KEEP_VAULT=1; shift ;;
    --reset-pin) RESET_PIN=1; shift ;;
    --logind) LOGIND=$2; shift 2 ;;
    --clear) CLEAR=$2; shift 2 ;;
    -h|--help) sed -n '2,8p' "$0"; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
done
[[ $DUX == dms || $DUX == qs ]] || die "--dux must be dms or qs"
[[ $LOGIND == fake || $LOGIND == system ]] || die "--logind must be fake or system"
[[ -d $PASSMAN_SRC/broker/cmd/passsman-host ]] || die "no broker source in $PASSMAN_SRC/broker"

step() { printf '[%s] %s\n' "$(date +%T)" "$*"; }
record() { printf '%s %s\n' "$1" "$2" >>"$PIDS"; }
wait_for() { # wait_for SECONDS TEST...
  local n=$(( $1 * 5 )); shift
  while (( n-- > 0 )); do "$@" && return 0; sleep 0.2; done
  return 1
}
alive() { kill -0 "$1" 2>/dev/null; }

# resolve_dux finds the Dux shell tree and the dms wrapper.
# DUX_SHELL may be a QML tree or a package root; when it is unset the tree is
# derived from the dms package on PATH. Only dms mode can run without a tree.
DMS_BIN=
SHELL_TREE=
derive_shell_tree() {
  local bin=$1 root c
  root=$(dirname "$(dirname "$(readlink -f -- "$bin")")")
  for c in "$root/share/dux/shell" "$root/share/dms/shell" "$root/share/quickshell/dux" "$root/share/dux" "$root/share/dms" "$root"; do
    if [[ -d $c && -f $c/shell.qml ]]; then printf '%s\n' "$c"; return 0; fi
  done
  return 1
}
resolve_dux() {
  if command -v dms >/dev/null 2>&1; then DMS_BIN=$(command -v dms); fi
  if [[ -n ${DUX_SHELL:-} ]]; then
    local root c
    root=$(readlink -f -- "$DUX_SHELL")
    [[ -d $root ]] || die "DUX_SHELL is not a directory: $DUX_SHELL"
    # A QML tree ships shell.qml at its root or in a known subfolder. A package
    # that embeds its UI has none; dms then runs without -c (embedded UI).
    SHELL_TREE=
    for c in "$root" "$root/share/dux/shell" "$root/share/dms/shell" \
             "$root/share/quickshell/dux" "$root/share/dux" "$root/share/dms"; do
      if [[ -f $c/shell.qml ]]; then SHELL_TREE=$c; break; fi
    done
    [[ -z $DMS_BIN && -x $root/bin/dms ]] && DMS_BIN=$root/bin/dms
  else
    [[ -n $DMS_BIN ]] || die "DUX_SHELL is not set and dms is not on PATH; set DUX_SHELL to the Dux shell QML tree"
    SHELL_TREE=$(derive_shell_tree "$DMS_BIN" || true)
  fi
  if [[ $DUX == qs ]]; then
    [[ -n $SHELL_TREE ]] || die "--dux qs needs DUX_SHELL (the Dux shell QML tree with shell.qml)"
  elif [[ -z $DMS_BIN ]]; then
    die "dms is not on PATH; put it on PATH or set DUX_SHELL to a package with bin/dms"
  fi
  [[ -n $DMS_BIN ]] && iso_path_prepend "$(dirname "$DMS_BIN")"
}

# ensure_gcroots pins the runtime packages that the isolated session needs.
ensure_gcroots() {
  command -v nix >/dev/null 2>&1 || die "nix is required for the runtime packages (sway, grim, wtype, wl-clipboard, wayland)"
  mkdir -p "$T/gcroots"
  local pair name attr
  for pair in sway:sway grim:grim wtype:wtype wl-clipboard:wl-clipboard wayland:wayland; do
    name=${pair%%:*}; attr=${pair##*:}
    [[ -e $T/gcroots/$name ]] && continue
    step "nix build nixpkgs#$attr (gcroot $name)"
    nix build -o "$T/gcroots/$name" "nixpkgs#$attr" || die "nix build nixpkgs#$attr failed"
  done
  # quickshell provides qs for ipc.sh. The dms package may already ship it.
  if [[ ! -e $T/gcroots/qs ]]; then
    step "nix build nixpkgs#quickshell (gcroot qs)"
    nix build -o "$T/gcroots/qs" nixpkgs#quickshell \
      || printf "warning: cannot build nixpkgs#quickshell; ipc.sh needs qs on PATH\n" >&2
  fi
}

# flake_artifacts builds the three flake packages. It returns non-zero when the
# flake or an output is not available, and the caller builds from source.
BROKER_OUT='' PLUGIN_OUT='' EXT_OUT=''
flake_artifacts() {
  command -v nix >/dev/null 2>&1 || return 1
  local out
  out=$(nix build --no-link --print-out-paths \
      "$PASSMAN_SRC#broker" "$PASSMAN_SRC#dux-plugin" "$PASSMAN_SRC#extension" 2>>"$T/logs/build.log") || return 1
  local -a outs=()
  mapfile -t outs <<<"$out"
  [[ ${#outs[@]} -eq 3 ]] || return 1
  BROKER_OUT=${outs[0]} PLUGIN_OUT=${outs[1]} EXT_OUT=${outs[2]}
}

build_from_source() {
  step "flake packages unavailable; build from source"
  mkdir -p "$T/bin"
  ( cd "$PASSMAN_SRC/broker" && GOPROXY=off go build -trimpath -o "$T/bin/" \
      ./cmd/passsman-host ./cmd/passsman-bridge ./cmd/passsman-pin ) >>"$T/logs/build.log" 2>&1 \
    || { tail -n 40 "$T/logs/build.log"; die "broker build failed"; }
  BROKER_OUT=$T/bin PLUGIN_OUT=$PASSMAN_SRC/dux EXT_OUT=$PASSMAN_SRC/extension/build/extension
  if [[ ! -d $PASSMAN_SRC/extension/node_modules ]]; then
    ( cd "$PASSMAN_SRC/extension" && npm ci ) >>"$T/logs/build.log" 2>&1 \
      || { tail -n 40 "$T/logs/build.log"; die "npm ci failed"; }
  fi
  ( cd "$PASSMAN_SRC/extension" && npm run build:extension ) >>"$T/logs/build.log" 2>&1 \
    || { tail -n 40 "$T/logs/build.log"; die "extension build failed"; }
}

install_broker() {
  local src=$1
  [[ -d $src ]] || die "no broker output at $src"
  mkdir -p "$T/bin"
  if [[ $src != "$T/bin" ]]; then
    cp -f "$src"/bin/passsman-host "$src"/bin/passsman-bridge "$src"/bin/passsman-pin "$T/bin/" \
      || die "broker copy failed"
  fi
  [[ -x $T/bin/passsman-host && -x $T/bin/passsman-bridge && -x $T/bin/passsman-pin ]] || die "broker binaries missing"
}

install_extension() {
  local src=$1
  [[ -f $src/manifest.json ]] || die "no manifest.json in extension output $src"
  if [[ -d $T/extension ]]; then chmod -R u+w "$T/extension" 2>/dev/null || true; fi
  rm -rf "$T/extension"
  mkdir -p "$T/extension"
  rsync -a --delete "$src/" "$T/extension/" || die "extension copy failed"
  chmod -R u+w "$T/extension" || die "extension copy failed"
}

install_plugin() {
  local src=$1 dst=$T/home/.config/dms/plugins/passman wlcopy
  [[ -f $src/plugin.json ]] || die "no plugin.json in plugin output $src"
  if [[ -d $dst ]]; then chmod -R u+w "$dst" 2>/dev/null || true; fi
  rm -rf "$dst"
  mkdir -p "$dst"
  rsync -a --exclude tests/ --exclude README.md --exclude THIRD-PARTY-NOTICES.md "$src/" "$dst/" || die "plugin copy failed"
  chmod -R u+w "$dst" || die "plugin copy failed"
  wlcopy=$(readlink -f "$GCR/wl-clipboard/bin/wl-copy")
  find "$dst" -type f \( -name '*.qml' -o -name '*.js' \) -exec sed -i \
    -e "s|__DMS_RBW_COMMAND__|$T/bin/fake-rbw|g" \
    -e "s|__DMS_WL_COPY_COMMAND__|$wlcopy|g" {} + || die "placeholder sed failed"
  # A flake plugin already carries an absolute rbw path; point it at the fake.
  find "$dst" -type f \( -name '*.qml' -o -name '*.js' \) -exec sed -i -E \
    -e "s|\"[^\"]*/bin/rbw\"|\"$T/bin/fake-rbw\"|g" {} + || die "rbw path sed failed"
  if grep -R -n --include='*.qml' --include='*.js' '__DMS_[A-Z_]*__' "$dst"; then
    die "unreplaced placeholder in plugin"
  fi
}

build_go_tool() {
  local name=$1
  ( cd "$HARNESS_DIR/tools/$name" && GOPROXY=off go build -trimpath -o "$T/bin/$name" . ) >>"$T/logs/build.log" 2>&1 \
    || { tail -n 40 "$T/logs/build.log"; die "$name build failed"; }
}

# The work dir must exist before the first write (run.pids).
mkdir -p "$T" || die "cannot create work dir $T"
chmod 0700 "$T" || die "cannot set mode on $T"

if [[ -s $PIDS ]]; then
  while read -r _ p; do
    alive "$p" && die "stack already running (pid $p); run stop.sh first"
  done <"$PIDS"
fi
: >"$PIDS" || die "cannot write $PIDS"

step "prepare directories under $T"
mkdir -p "$T"/{home/.config/dms/plugins,home/.local/share,home/.local/state,home/.cache,logs,shots,vault,etc/passsman,ns,sway,bin,build,cache} || die "mkdir failed"
install -d -m 0700 "$T/run" "$T/run/passman" "$T/state" "$T/state/pin" || die "install -d failed"
chmod 0700 "$T/run" "$T/run/passman" "$T/state" "$T/state/pin" "$T/vault"
rm -f "$T"/run/passman/*.sock "$T"/run/wayland-* "$T"/run/sway-ipc.*.sock "$T/run/bus" "$T/run/system_bus_socket"
ln -sfn fake-rbw "$T/bin/rbw"
for f in "$T"/logs/*.log; do if [[ -e $f ]]; then mv -f -- "$f" "$f.prev"; fi; done

resolve_dux
ensure_gcroots

if flake_artifacts; then
  step "use the flake packages (broker, dux-plugin, extension)"
else
  build_from_source
fi
install_broker "$BROKER_OUT"
install_extension "$EXT_OUT"

step "vault (synthetic)"
if (( ! KEEP_VAULT )) || [[ ! -e $T/vault/items.json ]]; then
  "$HARNESS_DIR/bin/fake-rbw" _reseed || die "vault seed failed"
fi
rm -f "$T/vault/unlocked"
"$HARNESS_DIR/bin/fake-rbw" _bump || die "cache bump failed"

step "build the harness Go tools"
build_go_tool promptclient
build_go_tool fakelogind
if [[ ! -x $T/bin/vptr ]]; then
  bash "$HARNESS_DIR/tools/vptr/build.sh" "$T/bin/vptr" >>"$T/logs/build.log" 2>&1 || die "vptr build failed"
fi
ln -sfn "$HARNESS_DIR/bin/fake-rbw" "$T/bin/fake-rbw"
printf 'src=%s\n' "$PASSMAN_SRC" >"$T/logs/build-info.txt"
git -C "$PASSMAN_SRC" log -1 --format='commit=%h %s' >>"$T/logs/build-info.txt" 2>/dev/null || true

step "host config (served root-owned at /etc/passsman by nsrun)"
rm -f "$T/state/attempts.json" "$T/state/attempts.json.lock"
wlcopy=$(readlink -f "$GCR/wl-clipboard/bin/wl-copy")
timeout_bin=$(dirname "$(readlink -f "$SYS/timeout")")/timeout
jq -n --arg T "$T" --arg o "$EXT_ORIGIN" --arg wl "$wlcopy" --arg to "$timeout_bin" '{
  extensionOrigin: $o, account: "livetest",
  vaultPinHelper: ($T + "/bin/passsman-pin"), vaultPinStore: ($T + "/state/pin/verifier.json"),
  rbw: ($T + "/bin/fake-rbw"), rbwCache: ($T + "/vault/rbw-cache.json"),
  attemptsPath: ($T + "/state/attempts.json"), relayExecutable: ($T + "/bin/passsman-bridge"),
  jevKeyFile: ($T + "/state/no-jev-key"), wlCopy: $wl, timeout: $to}' \
  >"$T/etc/passsman/host.json" || die "host.json failed"
jq -n --arg o "$EXT_ORIGIN" '{extensionOrigin: $o}' >"$T/etc/passsman/native-bridge.json" || die "native-bridge.json failed"

step "vault PIN (000000, synthetic)"
store=$T/state/pin/verifier.json
(( RESET_PIN )) && rm -f "$store"
if [[ $(env -i "${ISO_ENV[@]}" "$T/bin/passsman-pin" status --store "$store" 2>/dev/null) != set ]]; then
  touch "$T/vault/unlocked"
  { sleep 1; printf '000000\n'; sleep 1; printf '000000\n'; sleep 1; } |
    env -i "${ISO_ENV[@]}" TERM=dumb script -qec "$T/bin/passsman-pin set --store $store --rbw $T/bin/fake-rbw" /dev/null >"$T/logs/pin-set.log" 2>&1
  rc=$?
  rm -f "$T/vault/unlocked"
  [[ $rc -eq 0 ]] || { cat "$T/logs/pin-set.log"; die "passsman-pin set failed ($rc)"; }
fi
[[ $(env -i "${ISO_ENV[@]}" "$T/bin/passsman-pin" status --store "$store") == set ]] || die "PIN store not set"

step "install plugin from $PLUGIN_OUT"
install_plugin "$PLUGIN_OUT"

step "Dux settings (one bar, passman placed and enabled)"
cfg=$T/home/.config/dms
mkdir -p "$cfg/plugins"
cp -f "$HARNESS_DIR/dux-settings/settings.json" "$cfg/settings.json" || die "settings.json failed"
jq --arg c "$CLEAR" '.passman = ((.passman // {}) + {enabled: true} + (if $c == "" then {} else {clipboardClear: $c} end))' \
  "$HARNESS_DIR/dux-settings/plugin_settings.json" >"$cfg/plugin_settings.json" || die "plugin_settings.json failed"
# Skip the first-launch and "What's New" windows (markers in the config dir).
# The tree may carry a VERSION file; an embedded-UI package does not, so ask
# dms itself for the major.minor version.
touch "$cfg/.firstlaunch"
shellver=
if [[ -n $SHELL_TREE && -f $SHELL_TREE/VERSION ]]; then
  shellver=$(sed 's/^v//' "$SHELL_TREE/VERSION" | grep -oE '^[0-9]+\.[0-9]+' || true)
elif [[ -n $DMS_BIN ]]; then
  shellver=$("$DMS_BIN" version 2>/dev/null | grep -oE '[0-9]+\.[0-9]+' | head -n 1 || true)
fi
[[ -n $shellver ]] && touch "$cfg/.changelog-$shellver"

step "private D-Bus session bus"
env -i "${ISO_ENV[@]}" setsid dbus-daemon --session --address="unix:path=$T/run/bus" --nofork --nopidfile \
  >"$T/logs/dbus.log" 2>&1 </dev/null &
record dbus $!
wait_for 5 test -S "$T/run/bus" || die "session bus did not start"

step "headless Sway (renderer: $RENDERER)"
cat >"$T/sway/config" <<'SWAY'
# Minimal headless test session.
output HEADLESS-1 resolution 1920x1080 position 0 0 scale 1
xwayland disable
default_border none
focus_follows_mouse no
seat seat0 hide_cursor 0
SWAY
renv=()
[[ $RENDERER != auto ]] && renv=("WLR_RENDERER=$RENDERER")
env -i "${ISO_ENV[@]}" WLR_BACKENDS=headless WLR_LIBINPUT_NO_DEVICES=1 WLR_HEADLESS_OUTPUTS=1 "${renv[@]}" \
  setsid sway -c "$T/sway/config" >"$T/logs/sway.log" 2>&1 </dev/null &
record sway $!
wait_for 15 wayland_env >/dev/null || { tail -n 30 "$T/logs/sway.log"; die "sway did not start"; }
mapfile -t WENV < <(wayland_env)
printf '%s\n' "${WENV[@]}"
run_iso swaymsg -t get_outputs -r | jq -c '.[] | {name, active, rect, current_mode}' || die "swaymsg failed"

step "input devices: persistent virtual keyboard (wtype) and pointer (vptr)"
if [[ ! -x $T/bin/vptr ]]; then
  die "vptr was not built"
fi
rm -f "$T/run/vptr.fifo"
mkfifo -m 0600 "$T/run/vptr.fifo" || die "mkfifo failed"
run_iso setsid "$T/bin/vptr" 1920 1080 <>"$T/run/vptr.fifo" >"$T/logs/vptr.log" 2>&1 &
record vptr $!
run_iso setsid wtype -s 86400000 </dev/null >"$T/logs/kbd.log" 2>&1 &
record kbd $!
sleep 1
run_iso swaymsg -t get_seats -r | jq -c '.[] | {name, capabilities, devices: [.devices[].type]}'

benv=()
if [[ $LOGIND == fake ]]; then
  step "private system bus + fake logind"
  mkdir -p "$T/dbus" || die "mkdir failed"
  cat >"$T/dbus/system.conf" <<DBUS
<!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-BUS Bus Configuration 1.0//EN"
 "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">
<busconfig>
  <type>livetest-system</type>
  <listen>unix:path=$T/run/system_bus_socket</listen>
  <auth>EXTERNAL</auth>
  <policy context="default">
    <allow user="*"/>
    <allow own="*"/>
    <allow send_destination="*"/>
    <allow receive_sender="*"/>
  </policy>
</busconfig>
DBUS
  env -i "${ISO_ENV[@]}" setsid dbus-daemon --config-file="$T/dbus/system.conf" --nofork --nopidfile \
    >"$T/logs/sysbus.log" 2>&1 </dev/null &
  record sysbus $!
  wait_for 5 test -S "$T/run/system_bus_socket" || { cat "$T/logs/sysbus.log"; die "private system bus did not start"; }
  benv=("DBUS_SYSTEM_BUS_ADDRESS=unix:path=$T/run/system_bus_socket")
  env -i "${ISO_ENV[@]}" "${benv[@]}" setsid "$T/bin/fakelogind" >"$T/logs/fakelogind.log" 2>&1 </dev/null &
  record logind $!
  wait_for 5 grep -q ready "$T/logs/fakelogind.log" || { cat "$T/logs/fakelogind.log"; die "fake logind did not start"; }
fi

step "broker passsman-host (systemd-socket-activate in nsrun, via broker.sh)"
: >"$T/logs/broker.log"
"$HARNESS_DIR/bin/broker.sh" start || die "broker start failed"

step "Dux ($DUX)"
dux_args=(run)
if [[ $DUX == dms ]]; then
  [[ -n $SHELL_TREE ]] && dux_args+=(-c "$SHELL_TREE")
  run_iso QS_DISABLE_CRASH_HANDLER=1 setsid "$DMS_BIN" "${dux_args[@]}" >"$T/logs/dux.log" 2>&1 </dev/null &
else
  run_iso QS_DISABLE_CRASH_HANDLER=1 setsid qs -p "$SHELL_TREE" >"$T/logs/dux.log" 2>&1 </dev/null &
fi
record dux $!
wait_for 30 qs_pid >/dev/null || { tail -n 40 "$T/logs/dux.log"; die "quickshell did not start"; }
record qs "$(qs_pid)"

step "broker activation (Dux is the first client on dux.sock)"
wait_for 30 grep -q '^Executing: ' "$T/logs/broker.log" || { cat "$T/logs/broker.log"; die "broker was not activated"; }
sleep 2
bp=$(pid_of broker)
[[ $(cat "/proc/$bp/comm" 2>/dev/null) == passsman-host ]] || { cat "$T/logs/broker.log"; die "broker is not running"; }
cat "$T/logs/broker.log"
{
  printf 'export T=%q\n' "$T"
  printf 'export %q\n' "${ISO_ENV[@]}" "${WENV[@]}"
} >"$T/env.sh"
step "started; PIDs:"
cat "$PIDS"
step "env for manual commands: source $T/env.sh"
