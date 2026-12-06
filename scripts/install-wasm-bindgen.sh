#!/usr/bin/env bash
# Installs the wasm-bindgen CLI from the project's own release archive, at a
# pinned version and SHA-256, for a CI runner that starts empty.
#
# `cargo install wasm-bindgen-cli` compiles it, which is slow on a fresh
# runner. A cache is not used: a pinned digest is checked here instead.
#
# The version must match the wasm-bindgen crate in rust-api/Cargo.lock.
set -euo pipefail

version=0.2.130
case "$(uname -s):$(uname -m)" in
  Linux:x86_64)
    target=x86_64-unknown-linux-musl
    digest=9687f3bb551b9f66f37ed32a40d7913a00f7962db653054e56857bc306c3227f
    ;;
  Linux:aarch64|Linux:arm64)
    target=aarch64-unknown-linux-musl
    digest=99ffc93ce80081b91632e2b539b782821a8f3439ab0fddc645287462b2f55d3d
    ;;
  *)
    echo "No pinned wasm-bindgen archive for $(uname -s) $(uname -m): use cargo install wasm-bindgen-cli --version $version --locked" >&2
    exit 1
    ;;
esac
: "${RUNNER_TEMP:?RUNNER_TEMP must point to the CI runner's temporary directory}"
: "${GITHUB_PATH:?GITHUB_PATH must point to the CI runner's path file}"

name="wasm-bindgen-$version-$target"
archive="$RUNNER_TEMP/$name.tar.gz"
curl -fsSL \
  "https://github.com/wasm-bindgen/wasm-bindgen/releases/download/$version/$name.tar.gz" \
  -o "$archive"
printf '%s  %s\n' "$digest" "$archive" | sha256sum -c -
tar -xzf "$archive" -C "$RUNNER_TEMP"
"$RUNNER_TEMP/$name/wasm-bindgen" --version
echo "$RUNNER_TEMP/$name" >> "$GITHUB_PATH"
