import base64
import hashlib
import hmac
import os
import sys

if len(sys.argv) != 6:
    raise SystemExit("usage: sign-ready.py TIMESTAMP NONCE CORRELATION WORKSPACE PATH")
timestamp, nonce, correlation, workspace, path = sys.argv[1:]
secret = base64.b64decode(os.environ["AI_PLANE_SIGNING_SECRET"], validate=True)
if len(secret) != 32:
    raise SystemExit("invalid signing secret")
canonical = "\n".join(
    [
        "GET",
        path,
        hashlib.sha256(b"").hexdigest(),
        timestamp,
        nonce,
        correlation,
        workspace,
        "",
        "1",
    ]
)
print("v1=" + hmac.new(secret, canonical.encode(), hashlib.sha256).hexdigest())
