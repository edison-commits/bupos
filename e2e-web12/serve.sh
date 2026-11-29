#!/usr/bin/env bash
# WEB-11 rehearsal prod server (next start) on :54333 — sandbox only.
# This is verbatim the command documented in docs/web-register/TRIAL-RUNBOOK.md.
set -euo pipefail
cd "$(dirname "$0")/../code"
unset NODE_OPTIONS
set -a
# shellcheck disable=SC1091
source ./.env.sandbox
set +a
exec node node_modules/next/dist/bin/next start -p 54333 "$@"
