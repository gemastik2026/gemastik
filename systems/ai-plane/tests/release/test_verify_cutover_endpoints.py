from __future__ import annotations

import urllib.error
import urllib.request
from unittest.mock import MagicMock, patch

from release.preflight import check_http_health


def test_check_http_health_success() -> None:
    mock_response = MagicMock()
    mock_response.status = 200
    mock_response.read.return_value = b'{"status":"ok"}'
    mock_response.__enter__.return_value = mock_response

    with patch("urllib.request.urlopen", return_value=mock_response):
        res = check_http_health("http://127.0.0.1:9621/health", "LIGHTRAG_ADAPTER")
        assert res["status"] == "PASS"
        assert res["code"] == "LIGHTRAG_ADAPTER_HEALTH"


def test_check_http_health_failure() -> None:
    with patch("urllib.request.urlopen", side_effect=urllib.error.URLError("Connection refused")):
        res = check_http_health("http://127.0.0.1:9621/health", "LIGHTRAG_ADAPTER")
        assert res["status"] == "FAIL"
        assert res["code"] == "LIGHTRAG_ADAPTER_UNHEALTHY"
