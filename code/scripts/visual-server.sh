#!/usr/bin/env bash
# RS-1 visual harness server runner (card t_6f17007e).
#
# Why a script: `node --env-file=.env.sandbox next build` breaks on Node 26 --
# next build propagates its execArgv (--env-file=...) into the build workers'
# NODE_OPTIONS, and Node 26 refuses --env-file inside NODE_OPTIONS. Sourcing
# the sandbox env in the shell instead carries identical variables without
# execArgv plumbing. Sandbox values only (see .env.sandbox.example).
set -euo pipefail
cd "$(dirname "$0")/.."
set -a
# shellcheck disable=SC1091
source ./.env.sandbox
set +a
PORT="${VISUAL_PORT:-3102}"
node node_modules/next/dist/bin/next build
exec node node_modules/next/dist/bin/next start -p "$PORT"
