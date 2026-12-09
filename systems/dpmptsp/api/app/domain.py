from __future__ import annotations

import re
from typing import Any


SERVICE_CATALOG: list[dict[str, Any]] = [
    {
        "code": "research_clearance",
        "name": "Surat Keterangan Penelitian, KKL, atau KKN",
        "description": "Permohonan keterangan penelitian, praktik lapangan, atau pengabdian di Bojonegoro.",
        "external_handoff": False,
        "handoff_message": "",
        "fields": [
            {"key": "applicant_name", "label": "Nama pemohon", "type": "text", "required": True},
            {
                "key": "applicant_type",
                "label": "Jenis pemohon",
                "type": "select",
                "required": True,
                "options": ["individual", "organization"],
            },
            {"key": "project_title", "label": "Judul kegiatan", "type": "text", "required": True},
            {"key": "location", "label": "Lokasi kegiatan", "type": "textarea", "required": True},
            {"key": "start_date", "label": "Tanggal mulai", "type": "date", "required": True},
            {"key": "end_date", "label": "Tanggal selesai", "type": "date", "required": True},
        ],
        "documents": [
            {
                "field_key": "research_letter",
                "label": "Surat pengantar",
                "required": True,
                "mime_types": ["application/pdf"],
                "max_bytes": 5_242_880,
            },
            {
                "field_key": "proposal",
                "label": "Proposal kegiatan",
                "required": True,
                "mime_types": ["application/pdf"],
                "max_bytes": 10_485_760,
            },
        ],
    },
    {
        "code": "advertisement_permit",
        "name": "Izin Reklame",
        "description": "Permohonan izin pemasangan reklame pada lokasi yang diajukan.",
        "external_handoff": False,
        "handoff_message": "",
        "fields": [
            {"key": "applicant_name", "label": "Nama pemohon", "type": "text", "required": True},
            {
                "key": "business_name",
                "label": "Nama usaha atau organisasi",
                "type": "text",
                "required": True,
            },
            {
                "key": "placement",
                "label": "Lokasi pemasangan",
                "type": "textarea",
                "required": True,
            },
            {"key": "dimensions", "label": "Ukuran reklame", "type": "text", "required": True},
            {"key": "duration", "label": "Durasi pemasangan", "type": "text", "required": True},
        ],
        "documents": [
            {
                "field_key": "design",
                "label": "Desain reklame",
                "required": True,
                "mime_types": ["application/pdf", "image/jpeg", "image/png"],
                "max_bytes": 10_485_760,
            },
            {
                "field_key": "location_photo",
                "label": "Foto lokasi",
                "required": True,
                "mime_types": ["image/jpeg", "image/png"],
                "max_bytes": 5_242_880,
            },
        ],
    },
    {
        "code": "health_worker_permit",
        "name": "Izin Tenaga Kesehatan atau Tenaga Medis",
        "description": "Pengajuan izin praktik tenaga kesehatan dengan pemeriksaan berkas oleh petugas.",
        "external_handoff": True,
        "handoff_message": "Tahap lanjutan dapat memerlukan OSS atau sistem nasional terkait; sistem ini tidak mengklaim tahap eksternal berhasil.",
        "fields": [
            {
                "key": "applicant_name",
                "label": "Nama tenaga kesehatan",
                "type": "text",
                "required": True,
            },
            {
                "key": "nik",
                "label": "NIK",
                "type": "text",
                "required": True,
                "pattern": r"^[0-9]{16}$",
            },
            {
                "key": "profession",
                "label": "Profesi",
                "type": "select",
                "required": True,
                "options": ["nurse", "midwife", "pharmacist", "doctor", "other"],
            },
            {"key": "facility_name", "label": "Nama fasilitas", "type": "text", "required": True},
            {
                "key": "service_address",
                "label": "Alamat praktik",
                "type": "textarea",
                "required": True,
            },
        ],
        "documents": [
            {
                "field_key": "identity",
                "label": "Identitas pemohon",
                "required": True,
                "mime_types": ["application/pdf", "image/jpeg", "image/png"],
                "max_bytes": 5_242_880,
            },
            {
                "field_key": "diploma",
                "label": "Ijazah atau sertifikat profesi",
                "required": True,
                "mime_types": ["application/pdf"],
                "max_bytes": 10_485_760,
            },
            {
                "field_key": "practice_recommendation",
                "label": "Rekomendasi praktik",
                "required": True,
                "mime_types": ["application/pdf"],
                "max_bytes": 5_242_880,
            },
        ],
    },
]


def service_definition(service_code: str) -> dict[str, Any] | None:
    return next((service for service in SERVICE_CATALOG if service["code"] == service_code), None)


def validate_draft(
    service_code: str, payload: dict[str, Any], documents: list[dict[str, Any]]
) -> dict[str, Any]:
    service = service_definition(service_code)
    if service is None:
        return {
            "valid": False,
            "missing_fields": [],
            "missing_documents": [],
            "issues": ["Layanan tidak ditemukan"],
        }
    missing_fields: list[str] = []
    missing_documents: list[str] = []
    issues: list[str] = []
    for field in service["fields"]:
        value = payload.get(field["key"])
        if field["required"] and (value is None or (isinstance(value, str) and not value.strip())):
            missing_fields.append(field["key"])
            continue
        if value is not None and not isinstance(value, str):
            issues.append(f"{field['key']}: nilai harus berupa teks")
        if isinstance(value, str) and len(value) > 5000:
            issues.append(f"{field['key']}: nilai terlalu panjang")
        if value and field.get("pattern") and not re.fullmatch(field["pattern"], str(value)):
            issues.append(f"{field['key']}: format tidak valid")
        if value and field.get("options") and value not in field["options"]:
            issues.append(f"{field['key']}: pilihan tidak valid")

    by_key = {document.get("field_key"): document for document in documents}
    for policy in service["documents"]:
        document = by_key.get(policy["field_key"])
        if policy["required"] and document is None:
            missing_documents.append(policy["field_key"])
            continue
        if document is None:
            continue
        if document.get("mime_type") not in policy["mime_types"]:
            issues.append(f"{policy['field_key']}: format berkas tidak didukung")
        if int(document.get("size_bytes", 0)) > policy["max_bytes"]:
            issues.append(f"{policy['field_key']}: ukuran berkas melebihi batas")
        filename = str(document.get("filename", ""))
        if not filename or "/" in filename or "\\" in filename:
            issues.append(f"{policy['field_key']}: nama berkas tidak valid")

    return {
        "valid": not missing_fields and not missing_documents and not issues,
        "missing_fields": missing_fields[:20],
        "missing_documents": missing_documents[:20],
        "issues": issues[:20],
    }
