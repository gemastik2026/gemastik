"""Database models for public-information requests and their private files."""

from datetime import datetime, timezone
from typing import Optional

from sqlalchemy import (
    BigInteger,
    CheckConstraint,
    Column,
    DateTime,
    ForeignKey,
    Index,
    String,
    Text,
    UniqueConstraint,
    text,
)
from sqlmodel import Field, Relationship, SQLModel


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


class PermohonanInformasi(SQLModel, table=True):
    __tablename__ = "permohonan_informasi"
    __table_args__ = (
        CheckConstraint(
            "status IN ('pending', 'approved', 'rejected')", name="ck_permohonan_status"
        ),
        Index("ix_permohonan_informasi_created_id", "created_at", "id"),
        Index(
            "ix_permohonan_informasi_status_created_id",
            "status",
            "created_at",
            "id",
        ),
        Index(
            "ix_permohonan_informasi_processed_by_user_id",
            "processed_by_user_id",
        ),
        Index(
            "ix_permohonan_archive_processed_id",
            text("processed_at DESC"),
            text("id DESC"),
            postgresql_where=text("status IN ('approved', 'rejected')"),
        ),
    )

    id: Optional[int] = Field(default=None, primary_key=True)
    ticket_number: str = Field(
        sa_column=Column(String(50), unique=True, index=True, nullable=False)
    )
    nama_lengkap: str = Field(sa_column=Column(String(255), nullable=False))
    nik: str = Field(sa_column=Column(String(16), nullable=False))
    alamat: str = Field(sa_column=Column(Text, nullable=False))
    pekerjaan: str = Field(sa_column=Column(String(255), nullable=False))
    no_telpon: str = Field(sa_column=Column(String(30), nullable=False))
    email: str = Field(sa_column=Column(String(255), nullable=False))
    rincian_informasi: str = Field(sa_column=Column(Text, nullable=False))
    tujuan_penggunaan: str = Field(sa_column=Column(Text, nullable=False))
    cara_memperoleh: str = Field(sa_column=Column(String(100), nullable=False))
    cara_mendapatkan_salinan: str = Field(sa_column=Column(String(100), nullable=False))
    status: str = Field(
        default="pending", sa_column=Column(String(20), nullable=False, server_default="pending")
    )
    admin_response: Optional[str] = Field(default=None, sa_column=Column(Text, nullable=True))
    rejection_reason: Optional[str] = Field(default=None, sa_column=Column(Text, nullable=True))
    processed_at: Optional[datetime] = Field(
        default=None,
        sa_column=Column(DateTime(timezone=True), nullable=True),
    )
    processed_by_user_id: Optional[int] = Field(
        default=None,
        sa_column=Column(
            ForeignKey("users.id", ondelete="SET NULL"),
            nullable=True,
        ),
    )
    created_at: datetime = Field(
        default_factory=utc_now,
        sa_column=Column(DateTime(timezone=True), nullable=False),
    )
    updated_at: datetime = Field(
        default_factory=utc_now,
        sa_column=Column(DateTime(timezone=True), nullable=False),
    )

    berkas: list["BerkasDokumen"] = Relationship(
        back_populates="permohonan",
        sa_relationship_kwargs={"cascade": "all, delete-orphan", "passive_deletes": True},
    )


class BerkasDokumen(SQLModel, table=True):
    __tablename__ = "berkas_dokumen"
    __table_args__ = (
        CheckConstraint("jenis_berkas IN ('ktp', 'tor', 'result')", name="ck_berkas_jenis"),
        UniqueConstraint("permohonan_id", "jenis_berkas", name="uq_berkas_permohonan_jenis"),
    )

    id: Optional[int] = Field(default=None, primary_key=True)
    permohonan_id: int = Field(
        sa_column=Column(
            ForeignKey("permohonan_informasi.id", ondelete="CASCADE"),
            nullable=False,
        )
    )
    jenis_berkas: str = Field(sa_column=Column(String(20), nullable=False))
    nama_file_asli: str = Field(sa_column=Column(String(255), nullable=False))
    storage_path: str = Field(sa_column=Column(String(1024), nullable=False))
    tipe_mime: str = Field(sa_column=Column(String(255), nullable=False))
    ukuran_file: int = Field(sa_column=Column(BigInteger, nullable=False))
    uploaded_at: datetime = Field(
        default_factory=utc_now,
        sa_column=Column(DateTime(timezone=True), nullable=False),
    )

    permohonan: PermohonanInformasi = Relationship(back_populates="berkas")
