from __future__ import annotations

import hmac
import time
from datetime import datetime, timedelta, timezone
from urllib.parse import urlsplit

from fastapi import HTTPException, Request, status
from jose import JWTError, jwt
from passlib.context import CryptContext
from sqlmodel import Session, select

from .config import settings
from .models import AdminUser

pwd_context = CryptContext(schemes=["bcrypt"], deprecated="auto")
SAFE_METHODS = {"GET", "HEAD", "OPTIONS"}


def _origin(value: str | None) -> str | None:
    if not value:
        return None
    parsed = urlsplit(value.strip())
    if parsed.scheme not in {"http", "https"} or not parsed.netloc:
        return None
    return f"{parsed.scheme.lower()}://{parsed.netloc.lower()}"


def _settings(request: Request):
    return request.app.state


def require_integration_token(request: Request) -> None:
    provided = request.headers.get("X-Integration-Token", "")
    expected = request.app.state.integration_token
    if not provided or not hmac.compare_digest(provided, expected):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Unauthorized")


def require_officer_token(request: Request) -> None:
    """Temporary compatibility helper removed with the officer routes in Task 2."""
    provided = request.headers.get("X-Officer-Token", "")
    expected = getattr(request.app.state, "officer_token", "")
    if not provided or not expected or not hmac.compare_digest(provided, expected):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Unauthorized")


def require_trusted_origin(request: Request) -> None:
    if request.method.upper() in SAFE_METHODS:
        return
    submitted = request.headers.get("origin") or request.headers.get("referer")
    normalized = _origin(submitted)
    allowed = {_origin(value) for value in request.app.state.admin_origins}
    if normalized is None or normalized not in allowed:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Origin permintaan tidak diizinkan")


def get_password_hash(password: str) -> str:
    if not password or len(password.encode()) > 72:
        raise ValueError("Password harus 1-72 byte")
    return pwd_context.hash(password)


def verify_password(password: str, hashed_password: str) -> bool:
    try:
        return pwd_context.verify(password, hashed_password)
    except (ValueError, TypeError):
        return False


def create_access_token(subject: str, secret: str, expire_minutes: int) -> str:
    expires_at = datetime.now(timezone.utc) + timedelta(minutes=expire_minutes)
    return jwt.encode({"sub": subject, "exp": expires_at}, secret, algorithm="HS256")


def bootstrap_admin(engine, username: str, password: str) -> None:
    if not username and not password:
        return
    if bool(username) != bool(password):
        raise RuntimeError("ADMIN_USERNAME dan ADMIN_PASSWORD harus diatur bersama")
    with Session(engine) as session:
        existing = session.exec(select(AdminUser).where(AdminUser.username == username)).first()
        if existing:
            return
        session.add(AdminUser(username=username, hashed_password=get_password_hash(password)))
        session.commit()


def check_login_rate_limit(request: Request) -> None:
    now = time.monotonic()
    key = request.client.host if request.client else "unknown"
    attempts = [stamp for stamp in request.app.state.login_attempts.get(key, []) if now - stamp < 60]
    if len(attempts) >= request.app.state.login_rate_limit_per_minute:
        raise HTTPException(status_code=429, detail="Terlalu banyak percobaan login")
    attempts.append(now)
    request.app.state.login_attempts[key] = attempts


def get_current_admin(request: Request) -> AdminUser:
    credentials_error = HTTPException(status_code=401, detail="Sesi tidak valid atau telah berakhir")
    token = request.cookies.get("access_token")
    if not token:
        raise credentials_error
    try:
        payload = jwt.decode(token, request.app.state.session_secret, algorithms=["HS256"])
        username = payload.get("sub")
        if not isinstance(username, str) or not username:
            raise credentials_error
    except JWTError as exc:
        raise credentials_error from exc
    with Session(request.app.state.engine) as session:
        admin = session.exec(select(AdminUser).where(AdminUser.username == username)).first()
        if admin is None or not admin.is_active:
            raise credentials_error
        return admin
