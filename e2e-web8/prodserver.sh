#!/usr/bin/env bash
# WEB-6 (t_406ef922) prod-build E2E server (next start) on :54332.
# Unset the runtime-injected NODE_OPTIONS (lane gotcha) and source the sandbox env.
set -euo pipefail
cd "$(dirname "$0")/../wt/code"
unset NODE_OPTIONS
set -a
# shellcheck disable=SC1091
source ./.env.sandbox
set +a
exec node node_modules/next/dist/bin/next start -p 54332 "$@"
