#!/usr/bin/env bash
set -euo pipefail

REPO_DIR=$(cd "$(dirname "$0")/.." && pwd)
cd "$REPO_DIR"

test -x .venv/bin/python || {
  echo "Python environment missing. Run ./scripts/setup.sh first." >&2
  exit 1
}
command -v pnpm >/dev/null 2>&1 || {
  echo "pnpm is required. Run: corepack enable" >&2
  exit 1
}

echo "[1/6] API tests"
.venv/bin/python -m pytest -q apps/api/tests

echo "[2/6] Scanner and web tests"
pnpm test

echo "[3/6] TypeScript checks"
pnpm -r typecheck

echo "[4/6] Python compilation"
.venv/bin/python -m compileall -q apps/api/samajh_api scripts

echo "[5/6] Production web build"
pnpm build

echo "[6/6] Empty database migration"
TEMP_DIR=$(mktemp -d)
trap 'rm -rf "$TEMP_DIR"' EXIT
SAMAJH_DATABASE_URL="sqlite:///$TEMP_DIR/samajh.db" \
  .venv/bin/python scripts/migrate.py

echo "All verification checks passed."
