#!/usr/bin/env bash
# Copy the built Chrome extension into a fixed, real folder.
#
# Chrome resolves a symlink when the user picks a folder in "Load unpacked"
# and saves the final /nix/store path. A store path changes with each build,
# so a link would pin Chrome to one old version. A real folder at a fixed
# path keeps the same path.
#
# The folder is updated in place: new files are written next to the old ones
# and then renamed over them, and files that the new build does not have are
# removed last. The folder itself never disappears, so Chrome never sees it
# missing while it restarts the extension's service worker.
#
# Usage: install-extension.sh <built extension dir> <destination folder>
set -euo pipefail

src=$1
dest=$2

# An older generation installed a symlink here; replace it with a folder.
if [[ -L $dest || -f $dest ]]; then
  rm -f "$dest"
fi
mkdir -p "$dest"

# Write each file under a temporary name, then rename it into place.
while IFS= read -r -d '' rel; do
  rel=${rel#./}
  target="$dest/$rel"
  mkdir -p "$(dirname "$target")"
  tmp="$target.passman-new"
  cp --no-preserve=mode,ownership "$src/$rel" "$tmp"
  chmod u+rw,go-w "$tmp"
  mv -f "$tmp" "$target"
done < <(cd "$src" && find . -type f -print0)

# Remove files and empty folders that the new build does not have.
while IFS= read -r -d '' rel; do
  rel=${rel#./}
  if [[ ! -e "$src/$rel" ]]; then
    rm -f "$dest/$rel"
  fi
done < <(cd "$dest" && find . -type f -print0)
find "$dest" -mindepth 1 -type d -empty -delete

chmod -R u+rwX,go-w "$dest"
