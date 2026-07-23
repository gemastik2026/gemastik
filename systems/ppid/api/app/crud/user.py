"""Database operations for administrator accounts."""

from sqlmodel import Session, select

from app.core.security import get_password_hash
from app.models.user import User


def get_user_by_username(session: Session, *, username: str) -> User | None:
    return session.exec(select(User).where(User.username == username)).first()


def create_user_with_password(session: Session, *, username: str, password: str) -> User:
    username = username.strip()
    if not username or len(username) > 100:
        raise ValueError("Username wajib diisi dan maksimal 100 karakter")
    if any(ord(character) < 33 for character in username):
        raise ValueError("Username mengandung karakter tidak valid")
    if len(password) < 8:
        raise ValueError("Password minimal 8 karakter")
    if len(password.encode("utf-8")) > 72:
        raise ValueError("Password maksimal 72 byte")
    if get_user_by_username(session, username=username):
        raise ValueError("Username sudah digunakan")

    user = User(username=username, hashed_password=get_password_hash(password))
    session.add(user)
    session.commit()
    session.refresh(user)
    return user
