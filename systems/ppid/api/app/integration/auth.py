import secrets

from fastapi import HTTPException, Request, status


async def verify_integration_token(request: Request) -> None:
    expected = getattr(request.app.state, "integration_token", None)
    if expected is None:
        raise HTTPException(status_code=500, detail="Integration not configured")
    auth = request.headers.get("Authorization", "")
    if not auth.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Unauthorized")
    provided = auth.removeprefix("Bearer ").strip()
    if not secrets.compare_digest(provided, expected):
        raise HTTPException(status_code=401, detail="Unauthorized")
