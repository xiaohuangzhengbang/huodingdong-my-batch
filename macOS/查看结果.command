#!/bin/sh
cd "$(dirname "$0")/.." || exit 1
PATH="$PATH:/opt/homebrew/bin:/usr/local/bin" exec node automation-runtime/bin/batch.mjs --operator report "$@"
