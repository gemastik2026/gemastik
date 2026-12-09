from __future__ import annotations


def test_catalog_contains_three_mvp_services(client, integration_headers):
    response = client.get("/integration/v1/services", headers=integration_headers)

    assert response.status_code == 200
    assert [item["code"] for item in response.json()] == [
        "birth_certificate",
        "e_ktp",
        "migration",
    ]


def test_birth_certificate_reports_missing_fields_and_documents(client, integration_headers):
    response = client.post(
        "/integration/v1/birth_certificate/validate",
        headers=integration_headers,
        json={"payload": {"full_name": "Sari"}, "documents": []},
    )

    assert response.status_code == 200
    body = response.json()
    assert body["valid"] is False
    assert "nik" in body["missing_fields"]
    assert "birth_statement" in body["missing_documents"]


def test_invalid_nik_is_rejected_without_creating_application(client, integration_headers):
    payload = {
        "full_name": "Sari Wijaya",
        "nik": "123",
        "birth_date": "2020-01-02",
        "birth_place": "Bojonegoro",
        "father_name": "Budi Wijaya",
        "mother_name": "Rina Wijaya",
    }
    response = client.post(
        "/integration/v1/birth_certificate/validate",
        headers=integration_headers,
        json={"payload": payload, "documents": []},
    )

    assert response.status_code == 200
    assert response.json()["valid"] is False
    assert any("nik" in issue for issue in response.json()["issues"])


def test_requirements_are_owned_by_service_catalog(client, integration_headers):
    response = client.get(
        "/integration/v1/services/birth_certificate/requirements", headers=integration_headers
    )

    assert response.status_code == 200
    body = response.json()
    assert body["code"] == "birth_certificate"
    assert body["documents"][0]["field_key"] == "birth_statement"
    assert body["documents"][0]["required"] is True
