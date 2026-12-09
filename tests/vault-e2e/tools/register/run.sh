#!/usr/bin/env bash
# run.sh: run register.mjs with a node from NODE_BIN, PATH, or nix-do.
set -euo pipefail
HERE=$(cd -- "$(dirname -- "$(readlink -f -- "${BASH_SOURCE[0]}")")" && pwd -P)
# shellcheck source-path=SCRIPTDIR
# shellcheck source=../../bin/common.sh
source "$HERE/../../bin/common.sh"
if [[ -n ${NODE_BIN:-} ]]; then
  node_cmd=("$NODE_BIN")
elif command -v node >/dev/null 2>&1; then
  node_cmd=(node)
elif [[ -x ${HOME}/.local/bin/nix-do && -n ${SYSTEM_FLAKE:-} ]]; then
  node_cmd=("${HOME}/.local/bin/nix-do" nsu nodejs node)
else
  printf 'run.sh: no node; set NODE_BIN or put node on PATH\n' >&2
  exit 1
fi
exec "${node_cmd[@]}" "$HERE/register.mjs" "$@"
