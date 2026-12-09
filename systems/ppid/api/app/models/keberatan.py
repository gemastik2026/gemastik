"""Database models for information objections and their private attachments."""

from datetime import datetime, timezone
from typing import Optional

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    Column,
    DateTime,
    ForeignKey,
    Index,
    String,
    Text,
    UniqueConstraint,
)
from sqlmodel import Field, Relationship, SQLModel


JENIS_KEBERATAN = (
    "Penolakan atas permintaan informasi berdasarkan alasan pengecualian",
    "Tidak disediakannya informasi berkala",
    "Tidak ditanggapinya permintaan informasi",
    "Permintaan informasi ditanggapi tidak sebagaimana yang diminta",
    "Tidak dipenuhinya permintaan informasi",
    "Pengenaan biaya yang tidak wajar",
    "Penyampaian informasi yang melebihi waktu yang diatur",
)


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


class KeberatanInformasi(SQLModel, table=True):
    __tablename__ = "keberatan_informasi"
    __table_args__ = (
        CheckConstraint(
            "status IN ('pending', 'responded')",
            name="ck_keberatan_status",
        ),
        CheckConstraint(
            "pernyataan_disetujui IS TRUE",
            name="ck_keberatan_pernyataan",
        ),
        CheckConstraint(
            "jenis_keberatan IN ("
            "'Penolakan atas permintaan informasi berdasarkan alasan pengecualian', "
            "'Tidak disediakannya informasi berkala', "
            "'Tidak ditanggapinya permintaan informasi', "
            "'Permintaan informasi ditanggapi tidak sebagaimana yang diminta', "
            "'Tidak dipenuhinya permintaan informasi', "
            "'Pengenaan biaya yang tidak wajar', "
            "'Penyampaian informasi yang melebihi waktu yang diatur'"
            ")",
            name="ck_keberatan_jenis",
        ),
        UniqueConstraint(
            "permohonan_id",
            name="uq_keberatan_permohonan_id",
        ),
        Index("ix_keberatan_informasi_created_id", "created_at", "id"),
        Index(
            "ix_keberatan_informasi_status_created_id",
            "status",
            "created_at",
            "id",
        ),
        Index(
            "ix_keberatan_informasi_processed_by_user_id",
            "processed_by_user_id",
        ),
    )

    id: Optional[int] = Field(default=None, primary_key=True)
    ticket_number: str = Field(
        sa_column=Column(String(50), unique=True, index=True, nullable=False)
    )
    permohonan_id: int = Field(
        sa_column=Column(
            ForeignKey("permohonan_informasi.id", ondelete="RESTRICT"),
            nullable=False,
        )
    )
    nomor_permohonan: str = Field(sa_column=Column(String(50), nullable=False))
    nama_lengkap: str = Field(sa_column=Column(String(255), nullable=False))
    alamat: str = Field(sa_column=Column(Text, nullable=False))
    no_telpon: str = Field(sa_column=Column(String(30), nullable=False))
    email: str = Field(sa_column=Column(String(255), nullable=False))
    jenis_keberatan: str = Field(sa_column=Column(String(100), nullable=False))
    alasan_keberatan: str = Field(sa_column=Column(Text, nullable=False))
    kasus_posisi: str = Field(sa_column=Column(Text, nullable=False))
    pernyataan_disetujui: bool = Field(sa_column=Column(Boolean, nullable=False))
    status: str = Field(
        default="pending",
        sa_column=Column(String(20), nullable=False, server_default="pending"),
    )
    admin_response: Optional[str] = Field(default=None, sa_column=Column(Text, nullable=True))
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

    berkas_items: list["BerkasKeberatan"] = Relationship(
        back_populates="keberatan",
        sa_relationship_kwargs={
            "cascade": "all, delete-orphan",
            "passive_deletes": True,
        },
    )

    @property
    def berkas(self) -> Optional["BerkasKeberatan"]:
        """Return the legacy supporting-file view used by existing clients."""
        supporting = next(
            (item for item in self.berkas_items if item.jenis_berkas == "dokumen_pendukung"),
            None,
        )
        return supporting or (self.berkas_items[0] if self.berkas_items else None)


class BerkasKeberatan(SQLModel, table=True):
    __tablename__ = "berkas_keberatan"
    __table_args__ = (
        CheckConstraint(
            "jenis_berkas IN ('ktp', 'dokumen_pendukung')",
            name="ck_berkas_keberatan_jenis",
        ),
        UniqueConstraint(
            "keberatan_id",
            "jenis_berkas",
            name="uq_berkas_keberatan_jenis",
        ),
    )

    id: Optional[int] = Field(default=None, primary_key=True)
    keberatan_id: int = Field(
        sa_column=Column(
            ForeignKey("keberatan_informasi.id", ondelete="CASCADE"),
            nullable=False,
        )
    )
    jenis_berkas: str = Field(sa_column=Column(String(30), nullable=False))
    nama_file_asli: str = Field(sa_column=Column(String(255), nullable=False))
    storage_path: str = Field(sa_column=Column(String(1024), nullable=False))
    tipe_mime: str = Field(sa_column=Column(String(255), nullable=False))
    ukuran_file: int = Field(sa_column=Column(BigInteger, nullable=False))
    uploaded_at: datetime = Field(
        default_factory=utc_now,
        sa_column=Column(DateTime(timezone=True), nullable=False),
    )

    keberatan: KeberatanInformasi = Relationship(back_populates="berkas_items")
