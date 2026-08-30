#!/usr/bin/env bash
set -u
ROOT="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT" || exit 1
clear
python3 scripts/launcher.py "$@"
result=$?
if [ "$result" -ne 0 ] && [ "$result" -ne 130 ]; then
  echo
  read -r -p "Press Return to close this window…"
fi
exit "$result"
