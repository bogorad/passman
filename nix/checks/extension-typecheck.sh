#!/usr/bin/env bash
# Type-check the extension sources and the test sources. The corpus test reads
# ../research, so link the repository research folder as a sibling.
set -euo pipefail

ln -sfn "$research" ../research
npm run typecheck
npm run typecheck:tests
