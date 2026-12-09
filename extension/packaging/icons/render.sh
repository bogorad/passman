#!/usr/bin/env bash
# Render the Passman toolbar PNGs from the committed SVG. Material Symbols are
# Apache-2.0 (Google); see SOURCES.md. Run from anywhere.
set -euo pipefail
cd "$(dirname "$0")"
for size in 16 32 48 128; do
  ~/.local/bin/nix-do nsu librsvg rsvg-convert -w "$size" -h "$size" -o "icon-$size.png" passman.svg
done
