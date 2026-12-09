#!/usr/bin/env bash
# Run the extension unit tests and the corpus structure check. The corpus test
# reads ../research, so link the repository research folder as a sibling.
set -euo pipefail

ln -sfn "$research" ../research
npm run test:unit
