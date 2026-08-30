#!/usr/bin/env python3
"""Create the first local Samajh administrator without bundled credentials."""

from __future__ import annotations

import argparse
import getpass
import sys
from pathlib import Path

from sqlmodel import Session, select

REPO_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO_ROOT / "apps" / "api"))

from samajh_api.core.db import get_engine  # noqa: E402
from samajh_api.models.entities import AccountRole, UserAccount  # noqa: E402
from samajh_api.services.auth import hash_password, normalize_username  # noqa: E402


def main() -> None:
    parser = argparse.ArgumentParser(description="Create a local Samajh administrator.")
    parser.add_argument("--username", required=True)
    args = parser.parse_args()
    username = normalize_username(args.username)
    password = getpass.getpass("Password (12+ characters): ")
    confirmation = getpass.getpass("Confirm password: ")
    if password != confirmation:
        raise SystemExit("Passwords do not match.")
    try:
        password_hash = hash_password(password)
    except ValueError as exc:
        raise SystemExit(str(exc)) from exc
    with Session(get_engine()) as db:
        if db.exec(select(UserAccount)).first():
            raise SystemExit("Initial setup is already complete. Manage accounts from the Admin workspace.")
        account = UserAccount(username=username, password_hash=password_hash, role=AccountRole.ADMIN)
        db.add(account)
        db.commit()
    print(f"Created administrator '{username}'.")


if __name__ == "__main__":
    main()
