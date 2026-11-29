#!/usr/bin/env bash
# WEB-11 prod build launcher (lane law: unset NODE_OPTIONS, source .env.sandbox).
set -euo pipefail
cd "$(dirname "$0")/../code"
unset NODE_OPTIONS
set -a
# shellcheck disable=SC1091
source ./.env.sandbox
set +a
exec node node_modules/next/dist/bin/next build "$@"
