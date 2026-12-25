#!/usr/bin/env bash
# Starts the development API server with the settings of .env.local.
#
#   npm run dev:api            # the API server on 127.0.0.1:4000
#   npm run dev:api -- mcp     # the MCP server over stdio
#
# The server reads only its process environment: it has no .env loader, by
# design, because production gets its environment from Compose `env_file`
# and from Worker secrets. This script is how the keys that .env.example
# lists (Plaid, Tiingo, Anthropic and the rest) reach a development server.
#
# A variable already set in the shell wins over .env.local, so a one-off
# such as `RUST_BIND=127.0.0.1:4100 npm run dev:api` keeps its value.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$root"

if [[ -f .env.local ]]; then
  shell_exports="$(export -p)"
  set -a
  # shellcheck disable=SC1091
  . ./.env.local
  set +a
  # Put the shell's own values back over the file's.
  eval "$shell_exports"
fi

exec cargo run --quiet --manifest-path rust-api/Cargo.toml -p counterpoise-rust-api -- "$@"
