"""Pydantic request/response contracts for the service-focused PPID portal."""

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator


def _reject_control_characters(value: str, label: str) -> str:
    if any(ord(character) < 32 and character not in "\n\r\t" for character in value):
        raise ValueError(f"{label} mengandung karakter tidak valid")
    return value


def _strip_required(value: str, label: str) -> str:
    value = value.strip()
    if not value:
        raise ValueError(f"{label} wajib diisi")
    return _reject_control_characters(value, label)


class UserRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: int
    username: str


class LoginRequest(BaseModel):
    username: str = Field(min_length=1, max_length=100)
    password: str = Field(min_length=1, max_length=256)

    @field_validator("username")
    @classmethod
    def normalize_username(cls, value: str) -> str:
        return _strip_required(value, "Username")


class LoginResponse(BaseModel):
    message: str
    user: UserRead


class SubmissionRead(BaseModel):
    id: int
    ticket_number: str
    status: Literal["pending", "approved", "rejected"]
    created_at: datetime


class StatusLookup(BaseModel):
    ticket_number: str = Field(min_length=1, max_length=50)
    nik: str = Field(pattern=r"^\d{16}$")

    @field_validator("ticket_number")
    @classmethod
    def normalize_ticket(cls, value: str) -> str:
        return _strip_required(value, "Nomor tiket").upper()


class PublicFileRead(BaseModel):
    id: int
    nama_file_asli: str
    tipe_mime: str
    ukuran_file: int


class PublicStatusRead(BaseModel):
    ticket_number: str
    rincian_informasi: str
    status: Literal["pending", "approved", "rejected"]
    created_at: datetime
    processed_at: datetime | None
    admin_response: str | None
    rejection_reason: str | None
    result_file: PublicFileRead | None


class PublicArchiveItem(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: int
    ticket_number: str
    rincian_informasi: str
    status: Literal["approved", "rejected"]
    created_at: datetime
    processed_at: datetime


class PublicArchiveList(BaseModel):
    items: list[PublicArchiveItem]
    total: int
    page: int
    page_size: int
    years: list[int]


class AdminRequestSummary(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: int
    ticket_number: str
    nama_lengkap: str
    rincian_informasi: str
    status: Literal["pending", "approved", "rejected"]
    created_at: datetime
    processed_at: datetime | None


class AdminRequestList(BaseModel):
    items: list[AdminRequestSummary]
    total: int
    page: int
    page_size: int


class AdminFileRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: int
    jenis_berkas: Literal["ktp", "tor", "result"]
    nama_file_asli: str
    tipe_mime: str
    ukuran_file: int
    uploaded_at: datetime


class AdminRequestDetail(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: int
    ticket_number: str
    nama_lengkap: str
    nik: str
    alamat: str
    pekerjaan: str
    no_telpon: str
    email: str
    rincian_informasi: str
    tujuan_penggunaan: str
    cara_memperoleh: str
    cara_mendapatkan_salinan: str
    status: Literal["pending", "approved", "rejected"]
    admin_response: str | None
    rejection_reason: str | None
    processed_at: datetime | None
    processed_by_user_id: int | None
    created_at: datetime
    updated_at: datetime
    berkas: list[AdminFileRead]


class RejectRequest(BaseModel):
    rejection_reason: str = Field(min_length=1, max_length=20_000)

    @field_validator("rejection_reason")
    @classmethod
    def strip_reason(cls, value: str) -> str:
        return _strip_required(value, "Alasan penolakan")


class ObjectionSubmissionRead(BaseModel):
    id: int
    ticket_number: str
    status: Literal["pending", "responded"]
    created_at: datetime


class AdminObjectionSummary(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: int
    ticket_number: str
    nomor_permohonan: str
    nama_lengkap: str
    jenis_keberatan: str
    status: Literal["pending", "responded"]
    created_at: datetime
    processed_at: datetime | None


class AdminObjectionList(BaseModel):
    items: list[AdminObjectionSummary]
    total: int
    page: int
    page_size: int


class ObjectionFileRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: int
    jenis_berkas: Literal["ktp", "dokumen_pendukung"]
    nama_file_asli: str
    tipe_mime: str
    ukuran_file: int
    uploaded_at: datetime


class AdminObjectionDetail(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: int
    ticket_number: str
    permohonan_id: int
    nomor_permohonan: str
    nama_lengkap: str
    alamat: str
    no_telpon: str
    email: str
    jenis_keberatan: str
    alasan_keberatan: str
    kasus_posisi: str
    pernyataan_disetujui: bool
    status: Literal["pending", "responded"]
    admin_response: str | None
    processed_at: datetime | None
    processed_by_user_id: int | None
    created_at: datetime
    updated_at: datetime
    berkas: ObjectionFileRead | None
    berkas_items: list[ObjectionFileRead]


class RespondObjection(BaseModel):
    admin_response: str = Field(min_length=1, max_length=20_000)

    @field_validator("admin_response")
    @classmethod
    def strip_response(cls, value: str) -> str:
        return _strip_required(value, "Tanggapan admin")


class DashboardSummary(BaseModel):
    total: int
    pending: int
    approved: int
    rejected: int
    objections_total: int
    objections_pending: int
    objections_responded: int


class ActivityPoint(BaseModel):
    date: str
    requests: int
    objections: int
