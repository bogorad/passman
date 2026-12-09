#!/usr/bin/env bash
# common.sh: sourced by every vault-e2e script. It finds the test folder and
# the repository root, fixes the work dir T under the test folder, and points
# at the Playwright module and the Chromium binary.
set -euo pipefail

VAULT_E2E_DIR=$(cd -- "$(dirname -- "$(readlink -f -- "${BASH_SOURCE[0]}")")/.." && pwd -P)
REPO_ROOT=$(cd -- "$VAULT_E2E_DIR/../.." && pwd -P)

# T is the work dir. It must stay under the test folder: all state, the
# isolated home and the container data go there, and stop.sh removes it.
T=${PASSSMAN_VAULT_E2E_T:-${T:-$VAULT_E2E_DIR/.run}}
T=$(readlink -m -- "$T")
case $T in
  "$VAULT_E2E_DIR"/*) ;;
  *) printf '%s: T (%s) must be under %s\n' "${0##*/}" "$T" "$VAULT_E2E_DIR" >&2; exit 1 ;;
esac
export T PASSSMAN_VAULT_E2E_T=$T

export REPO_ROOT
export PASSSMAN_PLAYWRIGHT=${PASSSMAN_PLAYWRIGHT:-$REPO_ROOT/extension/node_modules/playwright}
if [[ -z ${PASSSMAN_CHROMIUM_EXECUTABLE:-} ]]; then
  PASSSMAN_CHROMIUM_EXECUTABLE=$(command -v chromium || command -v chromium-browser || true)
fi
export PASSSMAN_CHROMIUM_EXECUTABLE

die() { printf '%s: %s\n' "${0##*/}" "$*" >&2; exit 1; }

# resolve_rbw checks RBW_BIN (or rbw on PATH) and refuses a version that is
# not rbw-ng 1.20.0.
resolve_rbw() {
  local bin=${RBW_BIN:-} ver
  if [[ -z $bin ]]; then bin=$(command -v rbw || true); fi
  [[ -n $bin && -x $bin ]] || die "no rbw binary; set RBW_BIN (rbw-ng 1.20.0)"
  ver=$("$bin" --version 2>/dev/null || true)
  [[ $ver == *rbw-ng\ 1.20.0* ]] || die "RBW_BIN must be rbw-ng 1.20.0, got: ${ver:-none}"
  RBW_BIN=$(readlink -f -- "$bin")
  export RBW_BIN
}
