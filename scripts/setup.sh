#!/usr/bin/env bash
set -euo pipefail

REPO_DIR=$(cd "$(dirname "$0")/.." && pwd)
cd "$REPO_DIR"

command -v pnpm >/dev/null || { echo "pnpm is required (corepack enable)."; exit 1; }

find_python() {
  local candidate
  for candidate in "${PYTHON_BIN:-}" python3.14 python3.13 python3.12 python3.11 python3; do
    [ -n "$candidate" ] || continue
    command -v "$candidate" >/dev/null 2>&1 || continue
    if "$candidate" -c 'import sys; raise SystemExit(0 if sys.version_info >= (3, 11) else 1)' 2>/dev/null; then
      command -v "$candidate"
      return 0
    fi
  done
  return 1
}

PYTHON_PATH=$(find_python) || {
  echo "Python 3.11 or newer is required. Set PYTHON_BIN to its executable." >&2
  exit 1
}

if [ ! -x .venv/bin/python ]; then
  "$PYTHON_PATH" -m venv .venv
fi
.venv/bin/python -m pip install --upgrade pip
.venv/bin/python -m pip install -r apps/api/requirements.txt
pnpm install --frozen-lockfile

if [ ! -f .env ]; then
  cp .env.example .env
  echo "Created .env from .env.example."
fi

SAMAJH_DATABASE_URL="${SAMAJH_DATABASE_URL:-sqlite:///$REPO_DIR/data/samajh.db}" \
  .venv/bin/python scripts/migrate.py

echo "Samajh setup complete. No model was downloaded."
echo "Create the first admin with: .venv/bin/python scripts/create_admin.py --username admin"
echo "Start the project with: ./scripts/dev.sh"
if command -v ollama >/dev/null; then
  ollama list | grep -q 'qwen3-vl:8b' || echo "Warning: qwen3-vl:8b is not installed. Demo Mode still works."
else
  echo "Warning: Ollama is not installed. Demo Mode still works."
fi
