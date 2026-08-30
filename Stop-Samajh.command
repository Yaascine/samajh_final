#!/usr/bin/env bash
set -u
ROOT="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT" || exit 1
python3 scripts/launcher.py --stop "$@"
result=$?
if [ "$result" -ne 0 ]; then read -r -p "Press Return to close this window…"; fi
exit "$result"
