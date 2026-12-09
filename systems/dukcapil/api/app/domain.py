from __future__ import annotations

import re
from typing import Any


SERVICE_CATALOG: list[dict[str, Any]] = [
    {
        "code": "birth_certificate",
        "name": "Pengurusan Akta Kelahiran",
        "description": "Penerbitan dokumen akta kelahiran bagi penduduk Bojonegoro.",
        "fields": [
            {"key": "full_name", "label": "Nama lengkap", "type": "text", "required": True},
            {
                "key": "nik",
                "label": "NIK",
                "type": "text",
                "required": True,
                "pattern": r"^[0-9]{16}$",
            },
            {"key": "birth_date", "label": "Tanggal lahir", "type": "date", "required": True},
            {"key": "birth_place", "label": "Tempat lahir", "type": "text", "required": True},
            {"key": "father_name", "label": "Nama ayah", "type": "text", "required": True},
            {"key": "mother_name", "label": "Nama ibu", "type": "text", "required": True},
        ],
        "documents": [
            {
                "field_key": "birth_statement",
                "label": "Surat keterangan lahir",
                "required": True,
                "mime_types": ["application/pdf", "image/jpeg", "image/png"],
                "max_bytes": 5_242_880,
            },
            {
                "field_key": "family_card",
                "label": "Kartu keluarga",
                "required": True,
                "mime_types": ["application/pdf", "image/jpeg", "image/png"],
                "max_bytes": 5_242_880,
            },
            {
                "field_key": "parent_id",
                "label": "Identitas orang tua",
                "required": True,
                "mime_types": ["application/pdf", "image/jpeg", "image/png"],
                "max_bytes": 5_242_880,
            },
        ],
    },
    {
        "code": "e_ktp",
        "name": "KTP Elektronik",
        "description": "Pengajuan KTP elektronik baru, penggantian, atau perubahan data.",
        "fields": [
            {"key": "full_name", "label": "Nama lengkap", "type": "text", "required": True},
            {
                "key": "nik",
                "label": "NIK",
                "type": "text",
                "required": True,
                "pattern": r"^[0-9]{16}$",
            },
            {
                "key": "family_card_number",
                "label": "Nomor kartu keluarga",
                "type": "text",
                "required": True,
                "pattern": r"^[0-9]{16}$",
            },
            {"key": "address", "label": "Alamat", "type": "textarea", "required": True},
            {
                "key": "reason",
                "label": "Keperluan",
                "type": "select",
                "required": True,
                "options": ["new", "lost", "change_data"],
            },
        ],
        "documents": [
            {
                "field_key": "family_card",
                "label": "Kartu keluarga",
                "required": True,
                "mime_types": ["application/pdf", "image/jpeg", "image/png"],
                "max_bytes": 5_242_880,
            },
            {
                "field_key": "supporting_letter",
                "label": "Surat pendukung",
                "required": False,
                "mime_types": ["application/pdf", "image/jpeg", "image/png"],
                "max_bytes": 5_242_880,
            },
        ],
    },
    {
        "code": "migration",
        "name": "Pindah Datang atau Pindah Keluar",
        "description": "Pengajuan perpindahan domisili antarkabupaten.",
        "fields": [
            {"key": "full_name", "label": "Nama lengkap", "type": "text", "required": True},
            {
                "key": "nik",
                "label": "NIK",
                "type": "text",
                "required": True,
                "pattern": r"^[0-9]{16}$",
            },
            {
                "key": "current_address",
                "label": "Alamat asal",
                "type": "textarea",
                "required": True,
            },
            {
                "key": "destination_address",
                "label": "Alamat tujuan",
                "type": "textarea",
                "required": True,
            },
            {"key": "reason", "label": "Alasan pindah", "type": "textarea", "required": True},
        ],
        "documents": [
            {
                "field_key": "family_card",
                "label": "Kartu keluarga",
                "required": True,
                "mime_types": ["application/pdf", "image/jpeg", "image/png"],
                "max_bytes": 5_242_880,
            },
            {
                "field_key": "moving_letter",
                "label": "Surat keterangan pindah",
                "required": True,
                "mime_types": ["application/pdf", "image/jpeg", "image/png"],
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
