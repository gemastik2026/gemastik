from __future__ import annotations


def test_login_sets_http_only_cookie_and_me_returns_admin(client):
    response = client.post(
        "/api/auth/login",
        headers={"Origin": "http://testserver"},
        json={"username": "admin-test", "password": "password-test-123"},
    )
    assert response.status_code == 200
    assert "HttpOnly" in response.headers["set-cookie"]
    assert client.get("/api/auth/me").json()["username"] == "admin-test"


def test_wrong_login_is_generic_and_does_not_set_cookie(client):
    response = client.post(
        "/api/auth/login",
        headers={"Origin": "http://testserver"},
        json={"username": "missing", "password": "wrong"},
    )
    assert response.status_code == 401
    assert "missing" not in response.text
    assert "access_token=" not in response.headers.get("set-cookie", "")


def test_login_rejects_untrusted_origin(client):
    response = client.post(
        "/api/auth/login",
        headers={"Origin": "https://evil.example"},
        json={"username": "admin-test", "password": "password-test-123"},
    )
    assert response.status_code == 403


def test_logout_clears_cookie(client):
    login = client.post(
        "/api/auth/login",
        headers={"Origin": "http://testserver"},
        json={"username": "admin-test", "password": "password-test-123"},
    )
    assert login.status_code == 200
    logout = client.post("/api/auth/logout", headers={"Origin": "http://testserver"})
    assert logout.status_code == 200
    assert client.get("/api/auth/me").status_code == 401
