"""Small administrator-account CLI.

Usage: ``python -m app.cli create-admin USERNAME``.  The password is read
without echo, avoiding credentials in shell history or process arguments.
"""

import argparse
import getpass

from sqlmodel import Session

from app.crud.user import create_user_with_password
from app.db.database import engine


def main() -> None:
    parser = argparse.ArgumentParser(description="Administrasi Portal PPID")
    subparsers = parser.add_subparsers(dest="command", required=True)
    create_parser = subparsers.add_parser("create-admin", help="Buat akun admin baru")
    create_parser.add_argument("username")
    args = parser.parse_args()

    if args.command == "create-admin":
        password = getpass.getpass("Password baru: ")
        confirmation = getpass.getpass("Ulangi password: ")
        if password != confirmation:
            parser.error("Konfirmasi password tidak sama")
        with Session(engine) as session:
            try:
                user = create_user_with_password(
                    session,
                    username=args.username,
                    password=password,
                )
            except ValueError as exc:
                parser.error(str(exc))
        print(f"Admin '{user.username}' berhasil dibuat")


if __name__ == "__main__":
    main()
