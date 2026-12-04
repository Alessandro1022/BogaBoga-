#!/usr/bin/env bash
# Runs every migration + the behavioural tests against a throwaway Postgres.
# Usage:
#   ./scripts/test-db.sh                        # uses $DATABASE_URL if set
#   DATABASE_URL=postgres://... ./scripts/test-db.sh
#
# The target database must be EMPTY (it gets Supabase stubs installed).
# Easiest: docker run --rm -d -p 54329:5432 -e POSTGRES_PASSWORD=pg postgres:16
#          DATABASE_URL=postgres://postgres:pg@localhost:54329/postgres ./scripts/test-db.sh
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DB="${DATABASE_URL:-postgres://postgres:pg@localhost:54329/postgres}"

run() {
  echo "→ $1"
  psql "$DB" -v ON_ERROR_STOP=1 -q -f "$1" > /dev/null
}

run "$ROOT/tests/db/00_supabase_stubs.sql"
for f in "$ROOT"/supabase/migrations/*.sql; do
  run "$f"
done
echo "→ $ROOT/tests/db/10_logic_tests.sql"
psql "$DB" -v ON_ERROR_STOP=1 -q -t -f "$ROOT/tests/db/10_logic_tests.sql" | sed '/^\s*$/d' | tail -n 1
