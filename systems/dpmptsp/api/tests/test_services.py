from __future__ import annotations


def test_catalog_contains_three_mvp_services(client, integration_headers):
    response = client.get("/integration/v1/services", headers=integration_headers)

    assert response.status_code == 200
    assert [item["code"] for item in response.json()] == [
        "research_clearance",
        "advertisement_permit",
        "health_worker_permit",
    ]


def test_research_clearance_requires_project_fields_and_documents(client, integration_headers):
    response = client.post(
        "/integration/v1/research_clearance/validate",
        headers=integration_headers,
        json={"payload": {"applicant_name": "Kampus Bojonegoro"}, "documents": []},
    )

    assert response.status_code == 200
    body = response.json()
    assert body["valid"] is False
    assert "project_title" in body["missing_fields"]
    assert "research_letter" in body["missing_documents"]


def test_advertisement_requires_placement_and_rejects_unsupported_file(client, integration_headers):
    response = client.post(
        "/integration/v1/advertisement_permit/validate",
        headers=integration_headers,
        json={
            "payload": {"applicant_name": "Usaha Sari", "placement": "Jl. Veteran"},
            "documents": [
                {
                    "field_key": "design",
                    "filename": "desain.exe",
                    "mime_type": "application/octet-stream",
                    "size_bytes": 1200,
                }
            ],
        },
    )

    assert response.status_code == 200
    assert response.json()["valid"] is False
    assert any("design" in issue for issue in response.json()["issues"])


def test_requirements_include_external_handoff_note(client, integration_headers):
    response = client.get(
        "/integration/v1/services/health_worker_permit/requirements", headers=integration_headers
    )

    assert response.status_code == 200
    assert response.json()["external_handoff"] is True
    assert "OSS" in response.json()["handoff_message"]
