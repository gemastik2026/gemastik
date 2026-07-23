import hashlib
import time
from collections import OrderedDict

from fastapi import HTTPException, Request, status


_MAX_ENTRIES = 1000


class RateLimiter:
    def __init__(self, rate_per_minute: int, burst: int) -> None:
        self._rate = rate_per_minute
        self._burst = burst
        self._window: OrderedDict[str, list[float]] = OrderedDict()

    def _key(self, request: Request) -> str:
        token = request.headers.get("Authorization", "")
        return hashlib.sha256(token.encode()).hexdigest()

    async def __call__(self, request: Request) -> None:
        now = time.monotonic()
        entry_key = self._key(request)
        window = self._window.pop(entry_key, [])
        window[:] = [t for t in window if now - t < 60.0]
        if len(window) >= self._rate + self._burst:
            result = self._rate + self._burst
            retry_after = int(60.0 - (now - window[result - self._burst]))
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail="Rate limit exceeded",
                headers={"Retry-After": str(max(1, retry_after))},
            )
        window.append(now)
        self._window[entry_key] = window
        if len(self._window) > _MAX_ENTRIES:
            oldest = next(iter(self._window))
            del self._window[oldest]
