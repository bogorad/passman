#!/usr/bin/env bash
# Copy the built Chrome extension into a fixed, real folder.
#
# Chrome resolves a symlink when the user picks a folder in "Load unpacked"
# and saves the final /nix/store path. A store path changes with each build,
# so a link would pin Chrome to one old version. A real folder at a fixed
# path keeps the same path; each activation replaces its content in place.
#
# Usage: install-extension.sh <built extension dir> <destination folder>
set -euo pipefail

src=$1
dest=$2
parent=$(dirname "$dest")

mkdir -p "$parent"
tmp=$(mktemp -d "$parent/.chrome-extension.new.XXXXXX")
cp -R --no-preserve=mode,ownership "$src"/. "$tmp"/
chmod -R u+rwX,go-w "$tmp"

# An older generation installed a symlink here; replace it.
if [[ -L $dest || -f $dest ]]; then
  rm -f "$dest"
fi

if [[ -d $dest ]]; then
  old=$(mktemp -d "$parent/.chrome-extension.old.XXXXXX")
  rmdir "$old"
  mv "$dest" "$old"
  mv "$tmp" "$dest"
  rm -rf "$old"
else
  mv "$tmp" "$dest"
fi
