from __future__ import annotations

from .test_integration import valid_research_request


def test_mcp_integration_and_admin_workspace_are_the_only_operational_channels(
    client, integration_headers
):
    request = valid_research_request()
    validate = client.post(
        "/integration/v1/research_clearance/validate", headers=integration_headers, json=request
    )
    assert validate.status_code == 200
    assert validate.json()["valid"] is True

    created = client.post(
        "/integration/v1/research_clearance",
        headers={**integration_headers, "Idempotency-Key": "boundary-dpmptsp-0001"},
        json=request,
    )
    assert created.status_code == 200
    submission = created.json()

    assert client.get("/integration/v1/services", headers=integration_headers).status_code == 200
    assert (
        client.get(
            "/integration/v1/services/research_clearance/requirements", headers=integration_headers
        ).status_code
        == 200
    )
    assert (
        client.post(
            "/integration/v1/status",
            headers=integration_headers,
            json={"ticket_number": submission["ticket_number"]},
        ).json()["items"][0]["status"]
        == "submitted"
    )

    assert (
        client.post(
            "/api/auth/login",
            headers={"Origin": "http://testserver"},
            json={"username": "admin-test", "password": "password-test-123"},
        ).status_code
        == 200
    )
    listing = client.get("/api/admin/applications", params={"page_size": 50})
    assert listing.status_code == 200
    assert listing.json()["items"][0]["ticket_number"] == submission["ticket_number"]
    detail = client.get(f"/api/admin/applications/{submission['ticket_number']}")
    assert detail.status_code == 200
    assert detail.json()["documents"][0]["filename"] == "surat-penelitian.pdf"
    decision = client.post(
        f"/api/admin/applications/{submission['ticket_number']}/decision",
        headers={"Origin": "http://testserver"},
        json={"status": "under_review", "reason": "Pemeriksaan awal"},
    )
    assert decision.status_code == 200
    assert next(event for event in decision.json()["events"] if event["status"] == "under_review")[
        "actor_admin_id"
    ]

    after_decision = client.post(
        "/integration/v1/status",
        headers=integration_headers,
        json={"ticket_number": submission["ticket_number"]},
    )
    assert after_decision.status_code == 200
    assert after_decision.json()["items"][0]["status"] == "under_review"

    assert client.get("/api/services").status_code == 404
    assert client.post("/api/public/status", json={}).status_code == 404
    assert (
        client.get(
            "/api/officer/applications", headers={"X-Officer-Token": "not-a-runtime-path"}
        ).status_code
        == 404
    )
