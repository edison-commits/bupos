#!/usr/bin/env bash
# WEB-8 prod server (next start) on :54332 — sandbox only.
set -euo pipefail
cd "$(dirname "$0")/../code"
unset NODE_OPTIONS
set -a
# shellcheck disable=SC1091
source ./.env.sandbox
set +a
exec node node_modules/next/dist/bin/next start -p 54332 "$@"
