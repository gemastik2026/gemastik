from __future__ import annotations

import hmac

from fastapi import HTTPException, Request, status


def require_integration_token(request: Request) -> None:
    provided = request.headers.get("X-Integration-Token", "")
    expected = request.app.state.integration_token
    if not provided or not hmac.compare_digest(provided, expected):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Unauthorized")


def require_officer_token(request: Request) -> None:
    provided = request.headers.get("X-Officer-Token", "")
    expected = request.app.state.officer_token
    if not provided or not hmac.compare_digest(provided, expected):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Unauthorized")
