#!/usr/bin/env bash
# Runs, on this machine, the checks that the CI workflow runs, in the
# same order, and stops at the first that fails. `npm test` alone leaves out
# the Rust workspace, the HTTP and MCP suites and the static checks, so a
# change can pass it and fail CI.
#
# Usage: npm run ci:local -- [--worker] [--no-e2e] [--no-deny]
#   --worker   also run the Worker job (needs worker-build and wasm-bindgen)
#   --no-e2e   leave out the Playwright suite
#   --no-deny  leave out cargo-deny (it needs `cargo install cargo-deny`)
#
# Not run here: the secret scan (gitleaks) and the coverage summary.
set -euo pipefail

worker=false
e2e=true
deny=true
for arg in "$@"; do
  case "$arg" in
    --worker) worker=true ;;
    --no-e2e) e2e=false ;;
    --no-deny) deny=false ;;
    *) echo "Unknown option: $arg" >&2; exit 2 ;;
  esac
done

cd "$(dirname "$0")/.."
manifest=rust-api/Cargo.toml
started=$SECONDS

step() {
  local name=$1
  shift
  local at=$SECONDS
  echo
  echo "==> $name"
  "$@"
  echo "    ok ($((SECONDS - at)) s)"
}

# static-checks
step "Build the browser WASM" npm run core:wasm:build
step "Audit the npm production packages" npm audit --omit=dev --audit-level=high
step "Lint" npm run lint
# The public mirror has no workflow lint: it does not carry the script.
if [[ -f scripts/lint-workflows.sh ]]; then
  step "Lint the workflows" npm run lint:workflows
fi
step "Type check" npx tsc --noEmit
step "Build the client" npm run build

# rust-workspace
if $deny; then
  step "Refresh the crates.io index" cargo update --dry-run --manifest-path "$manifest"
  step "cargo-deny" cargo deny --manifest-path "$manifest" --locked check
fi
step "Rust formatting" cargo fmt --all --check --manifest-path "$manifest"
step "Rust lint" cargo clippy --workspace --all-targets --manifest-path "$manifest" -- -D warnings
step "Rust tests" cargo test --workspace --manifest-path "$manifest"
step "Core for WebAssembly" cargo build -p ledger-core --target wasm32-unknown-unknown --manifest-path "$manifest"
step "Server for WebAssembly" cargo clippy -p counterpoise-rust-api --no-default-features \
  --target wasm32-unknown-unknown --manifest-path "$manifest" -- -D warnings
step "Build the server and ledger-cli" cargo build --locked -p counterpoise-rust-api -p ledger-cli --manifest-path "$manifest"
step "openapi.json is current" npm run openapi:check

# unit-tests (CI runs them with coverage)
step "Unit, DOM and database tests" npx vitest run

# rust-workspace, the suites against the server
step "HTTP suites against the Rust server" npm run test:http
step "MCP suites over HTTP" npm run test:mcp:http
step "MCP suites over stdio" npm run test:mcp:stdio

if $worker; then
  step "Worker for WebAssembly" cargo clippy -p counterpoise-worker -p counterpoise-rust-api \
    --no-default-features --target wasm32-unknown-unknown --manifest-path "$manifest" -- -D warnings
  step "Build the Worker" npm run worker:build
  step "HTTP suites against the Worker" npm run test:http:worker
  step "MCP suites against the Worker" npm run test:mcp:worker
fi

if $e2e; then
  step "End-to-end tests" npm run test:e2e
fi

echo
echo "All checks passed in $((SECONDS - started)) s."
