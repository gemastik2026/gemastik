"""Shared FastAPI dependencies."""

from typing import Annotated
from urllib.parse import urlsplit

from fastapi import Depends, HTTPException, Request, status
from jose import JWTError, jwt
from sqlmodel import Session

from app.core.config import settings
from app.crud.user import get_user_by_username
from app.db.database import get_db
from app.models.user import User


SAFE_METHODS = {"GET", "HEAD", "OPTIONS"}


def _origin(value: str) -> str | None:
    parsed = urlsplit(value.strip())
    if parsed.scheme not in {"http", "https"} or not parsed.netloc:
        return None
    return f"{parsed.scheme.lower()}://{parsed.netloc.lower()}"


import os

def require_trusted_origin(request: Request) -> None:
    """Block cross-origin state changes made with an administrator cookie."""
    if request.method.upper() in SAFE_METHODS:
        return

    submitted_origin = request.headers.get("origin")
    if not submitted_origin:
        submitted_origin = request.headers.get("referer")
    normalized_origin = _origin(submitted_origin) if submitted_origin else None

    allowed_origins = {_origin(origin) for origin in settings.cors_origins}
    allowed_origins.discard(None)

    for host_header in (
        request.headers.get("x-forwarded-host"),
        request.headers.get("host"),
        os.environ.get("VERCEL_URL"),
    ):
        if host_header:
            cleaned_host = host_header.strip()
            if not cleaned_host.startswith("http"):
                allowed_origins.add(_origin(f"https://{cleaned_host}"))
                allowed_origins.add(_origin(f"http://{cleaned_host}"))
            else:
                allowed_origins.add(_origin(cleaned_host))
    allowed_origins.discard(None)

    if normalized_origin is None or normalized_origin not in allowed_origins:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Origin permintaan tidak diizinkan",
        )


def get_current_user(
    session: Annotated[Session, Depends(get_db)],
    request: Request,
) -> User:
    """Resolve an administrator exclusively from the HttpOnly session cookie."""
    credentials_error = HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Sesi tidak valid atau telah berakhir",
    )
    token = request.cookies.get("access_token")
    if not token:
        raise credentials_error

    try:
        payload = jwt.decode(
            token,
            settings.require_secret_key(),
            algorithms=[settings.ALGORITHM],
        )
        username = payload.get("sub")
        if not isinstance(username, str) or not username:
            raise credentials_error
    except JWTError as exc:
        raise credentials_error from exc

    user = get_user_by_username(session=session, username=username)
    if user is None:
        raise credentials_error
    return user
