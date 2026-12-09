#!/usr/bin/env bash
# build.sh OUT: build the vptr virtual pointer helper with tools from nixpkgs.
set -euo pipefail
# The wayland library it links is GC-rooted at T/gcroots/wayland (start.sh).
out=${1:?usage: build.sh OUT}
dir=$(dirname -- "$(readlink -f -- "${BASH_SOURCE[0]}")")
path_of() { nix build --no-link --print-out-paths "$1" | head -n 1; }
protos=$(path_of nixpkgs#wlr-protocols) || exit 1
wdev=$(path_of "nixpkgs#wayland^dev") || exit 1
wlib=$(path_of "nixpkgs#wayland^out") || exit 1
scanner=$(path_of "nixpkgs#wayland-scanner^bin") || exit 1
gccdir=$(path_of "nixpkgs#gcc^out") || exit 1
xml=$protos/share/wlr-protocols/unstable/wlr-virtual-pointer-unstable-v1.xml
[[ -r $xml ]] || { echo "build.sh: no $xml" >&2; exit 1; }
work=$(mktemp -d) || exit 1
trap 'rm -rf "$work"' EXIT
"$scanner/bin/wayland-scanner" client-header "$xml" "$work/wlr-virtual-pointer-unstable-v1-client-protocol.h" || exit 1
"$scanner/bin/wayland-scanner" private-code "$xml" "$work/protocol.c" || exit 1
"$gccdir/bin/gcc" -O2 -Wall -I"$work" -I"$wdev/include" -o "$out" "$dir/vptr.c" "$work/protocol.c" \
  -L"$wlib/lib" -Wl,-rpath,"$wlib/lib" -lwayland-client
