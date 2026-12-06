#!/usr/bin/env bash
# The restore drill: proves that the newest backup restores, and that the
# restored ledger passes the audit. Run it once a month
# (guides/database-management.md#the-restore-drill).
#
# Usage: scripts/restore-drill.sh [--identity <age identity file>] [<dump file>]
#
# Without a file it fetches the newest daily dump of the export bucket
# (today's, else yesterday's, else the day before) with wrangler, which
# needs Cloudflare credentials. Only a missing object moves the search to an
# older name: any other wrangler error stops the drill and shows the error.
# An encrypted dump (.age) needs the private key: --identity <file>, or the
# AGE_IDENTITY_FILE variable, for example
#   AGE_IDENTITY_FILE=<(op read "op://<vault>/<item>/<field>") scripts/restore-drill.sh
# With a key and no file, the drill must find an encrypted dump: a plain one
# fails the drill, because it would not prove that the key restores.
# The drill loads the dump into a new scratch database with ledger-cli, runs
# `ledger-cli audit` on it, prints the book list, and deletes the scratch
# files. It changes nothing in the bucket or in any other database.
set -euo pipefail

cd "$(dirname "$0")/.."
bucket="${RESTORE_DRILL_BUCKET:-counterpoise-exports}"
identity="${AGE_IDENTITY_FILE:-}"
file=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --identity) identity="$2"; shift 2 ;;
    -h|--help) sed -n '2,19p' "$0"; exit 0 ;;
    *) file="$1"; shift ;;
  esac
done

# COUNTERPOISE_RUST_BIN_DIR names the directory of the Rust binaries, as it
# does for the tests (tests/helpers/rust-binaries.ts); the coverage run
# builds them elsewhere.
if [[ -n "${COUNTERPOISE_RUST_BIN_DIR:-}" ]]; then
  cli="$COUNTERPOISE_RUST_BIN_DIR/ledger-cli"
else
  cli=rust-api/target/release/ledger-cli
  [[ -x "$cli" ]] || cli=rust-api/target/debug/ledger-cli
fi
if [[ ! -x "$cli" ]]; then
  echo "Build ledger-cli first: cargo build --manifest-path rust-api/Cargo.toml -p ledger-cli" >&2
  exit 2
fi

work="$(mktemp -d "${TMPDIR:-/tmp}/restore-drill.XXXXXX")"
trap 'rm -rf "$work"' EXIT

# RESTORE_DRILL_WRANGLER and RESTORE_DRILL_TODAY are for the test
# (tests/scripts/restore-drill.test.ts): a stub in place of wrangler, and a
# fixed day.
wrangler="${RESTORE_DRILL_WRANGLER:-$PWD/scripts/wrangler.sh}"
today="${RESTORE_DRILL_TODAY:-$(date -u +%F)}"

# The day `$2` days before the day `$1` (YYYY-MM-DD), with BSD or GNU date.
days_before() {
  date -u -j -v-"$2"d -f %F "$1" +%F 2>/dev/null || date -u -d "$1 -$2 day" +%F
}

fetched=""
if [[ -z "$file" ]]; then
  for offset in 0 1 2; do
    day="$(days_before "$today" "$offset")"
    for name in "counterpoise-$day.json.age" "counterpoise-$day.json"; do
      if (cd rust-api/worker && bash "$wrangler" r2 object get "$bucket/$name" \
            --remote --file "$work/$name") >"$work/fetch.log" 2>&1; then
        file="$work/$name"
        fetched="$day"
        break 2
      fi
      # Only a missing object may move to the next name. If another error
      # did, the drill could take an older plain dump and pass.
      if ! grep -q "The specified key does not exist" "$work/fetch.log"; then
        echo "The fetch of $bucket/$name failed:" >&2
        grep -v "^npm warn" "$work/fetch.log" >&2 || true
        exit 1
      fi
    done
  done
  [[ -n "$file" ]] || { echo "No daily dump of the last three days in $bucket." >&2; exit 1; }
  echo "Fetched $(basename "$file") from $bucket."
  if [[ "$fetched" != "$today" ]]; then
    echo "Note: $bucket has no dump of $today; this is the dump of $fetched."
  fi
  if [[ -n "$identity" && "$file" != *.age ]]; then
    echo "Restore drill FAILED: a key was given, but the newest dump, $(basename "$file"), is not encrypted." >&2
    echo "It cannot prove that the key restores. Check BACKUP_AGE_RECIPIENT and the backup job." >&2
    exit 1
  fi
fi

dump="$file"
if [[ "$file" == *.age ]]; then
  [[ -n "$identity" ]] || { echo "$file is encrypted: pass --identity or set AGE_IDENTITY_FILE." >&2; exit 2; }
  command -v age >/dev/null || { echo "The age CLI is not installed (brew install age)." >&2; exit 2; }
  dump="$work/dump.json"
  age -d -i "$identity" -o "$dump" "$file"
  echo "Decrypted $(basename "$file")."
fi

export DATABASE_PATH="$work/drill.db"
"$cli" load "$dump"
"$cli" list-books
if "$cli" audit; then
  echo "Restore drill passed: the dump loads and the ledger audit is clean."
else
  echo "Restore drill FAILED: the dump loads, but the ledger audit found problems (above)." >&2
  exit 1
fi
