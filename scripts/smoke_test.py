#!/usr/bin/env python3
"""Quick local system check for a running Samajh installation."""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import sqlite3
import sys
import urllib.error
import urllib.request

sys.path.insert(0, str(Path(__file__).resolve().parent))
from launcher import MODEL, app_data_dir  # noqa: E402


def request_json(url: str) -> dict | None:
    try:
        with urllib.request.urlopen(url, timeout=5) as response:
            value = json.loads(response.read().decode("utf-8"))
            return value if response.status == 200 and isinstance(value, dict) else None
    except (OSError, ValueError, urllib.error.URLError):
        return None


def web_ok(url: str) -> bool:
    try:
        with urllib.request.urlopen(url, timeout=5) as response:
            return response.status == 200 and b"Samajh" in response.read(250_000)
    except (OSError, urllib.error.URLError):
        return False


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--api-port", type=int, default=int(os.environ.get("SAMAJH_API_PORT", "8000"))
    )
    parser.add_argument(
        "--web-port", type=int, default=int(os.environ.get("SAMAJH_WEB_PORT", "3000"))
    )
    parser.add_argument("--data-dir", default=os.environ.get("SAMAJH_DATA_DIR"))
    args = parser.parse_args()
    data = Path(args.data_dir).expanduser().resolve() if args.data_dir else app_data_dir()
    ready = request_json(f"http://127.0.0.1:{args.api_port}/health/ready")
    database = data / "samajh.db"
    db_ok = False
    try:
        with sqlite3.connect(database) as connection:
            db_ok = connection.execute("SELECT 1").fetchone() == (1,)
    except sqlite3.Error:
        pass
    storage_ok = False
    try:
        data.mkdir(parents=True, exist_ok=True)
        probe = data / ".smoke-probe"
        probe.write_text("ok", encoding="utf-8")
        probe.unlink()
        storage_ok = True
    except OSError:
        pass
    ai = (ready or {}).get("components", {}).get("ollama", {})
    checks = [
        ("Database", db_ok),
        ("API", bool(ready and ready.get("ready"))),
        ("Web", web_ok(f"http://127.0.0.1:{args.web_port}")),
        ("Ollama", bool(ai.get("available"))),
        (MODEL, bool(ai.get("available") and ai.get("model") == MODEL)),
        ("Storage", storage_ok),
    ]
    print("Samajh System Check\n")
    for label, passed in checks:
        print(f"[{'OK' if passed else '--'}] {label}")
    core_labels = {"Database", "API", "Web", "Storage"}
    core_ready = all(passed for label, passed in checks if label in core_labels)
    print(f"\n{'Ready' if core_ready else 'Not ready'}: http://localhost:{args.web_port}")
    if core_ready and not ai.get("available"):
        print("Local AI is unavailable; Demo Mode remains ready.")
    return 0 if core_ready else 1


if __name__ == "__main__":
    raise SystemExit(main())
