"""Public PPID submission, status, objection, and transparency endpoints."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile, status
from fastapi.responses import FileResponse
from pydantic import ValidationError
from sqlmodel import Session, select

from app.core.uploads import (
    KTP_POLICY,
    OBJECTION_KTP_POLICY,
    OBJECTION_POLICY,
    TOR_POLICY,
    resolve_stored_file,
    validate_upload,
)
from app.services.information_requests import (
    CreateInformationRequestCommand,
    InformationRequestDraft,
    InformationRequestService,
    StatusIdentifier,
)
from app.db.database import get_db
from app.models.keberatan import BerkasKeberatan
from app.models.permohonan import BerkasDokumen, PermohonanInformasi
from app.schemas.portal import (
    ObjectionSubmissionRead,
    PublicArchiveList,
    PublicStatusRead,
    StatusLookup,
    SubmissionRead,
)
from app.services.objections import (
    CreateObjectionCommand,
    ObjectionAlreadyExistsError,
    ObjectionDraft,
    ObjectionNotFoundError,
    ObjectionService,
)
from app.services.reporting import ReportingService

router = APIRouter(prefix="/public", tags=["public"])


def _file_response(file: BerkasDokumen | BerkasKeberatan) -> FileResponse:
    path = resolve_stored_file(file.storage_path)
    return FileResponse(
        path=path,
        filename=file.nama_file_asli,
        media_type=file.tipe_mime,
        headers={"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"},
    )


@router.post("/permohonan", response_model=SubmissionRead, status_code=status.HTTP_201_CREATED)
async def submit_request(
    session: Annotated[Session, Depends(get_db)],
    nama_lengkap: Annotated[str, Form()],
    nik: Annotated[str, Form()],
    alamat: Annotated[str, Form()],
    pekerjaan: Annotated[str, Form()],
    no_telpon: Annotated[str, Form()],
    email: Annotated[str, Form()],
    rincian_informasi: Annotated[str, Form()],
    tujuan_penggunaan: Annotated[str, Form()],
    cara_memperoleh: Annotated[str, Form()],
    cara_mendapatkan_salinan: Annotated[str, Form()],
    ktp: Annotated[UploadFile, File()],
    tor: Annotated[UploadFile | None, File()] = None,
) -> SubmissionRead:
    try:
        draft = InformationRequestDraft.model_validate(
            {
                "nama_lengkap": nama_lengkap,
                "nik": nik,
                "alamat": alamat,
                "pekerjaan": pekerjaan,
                "no_telpon": no_telpon,
                "email": email,
                "rincian_informasi": rincian_informasi,
                "tujuan_penggunaan": tujuan_penggunaan,
                "cara_memperoleh": cara_memperoleh,
                "cara_mendapatkan_salinan": cara_mendapatkan_salinan,
            }
        )
    except ValidationError as exc:
        raise HTTPException(status_code=422, detail=str(exc.errors())) from exc
    validation = InformationRequestService.validate(draft)
    if not validation.valid:
        raise HTTPException(
            status_code=422, detail=f"Kolom tidak valid: {', '.join(validation.missing_fields)}"
        )

    validated_ktp = await validate_upload(ktp, KTP_POLICY, "KTP")
    validated_tor = await validate_upload(tor, TOR_POLICY, "ToR") if tor and tor.filename else None

    command = CreateInformationRequestCommand(
        draft=draft,
        source="public_portal",
        ktp_upload=validated_ktp,
        tor_upload=validated_tor,
    )

    try:
        result = InformationRequestService.create(session, command)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc

    return SubmissionRead(
        id=result.id,
        ticket_number=result.ticket_number,
        status="pending",
        created_at=result.created_at,
    )


@router.post("/permohonan/status", response_model=PublicStatusRead)
def request_status(
    payload: StatusLookup, session: Annotated[Session, Depends(get_db)]
) -> PublicStatusRead:
    identifier = StatusIdentifier(ticket_number=payload.ticket_number, nik=payload.nik)
    results = InformationRequestService.lookup(session, identifier)
    if not results:
        raise HTTPException(status_code=404, detail="Permohonan tidak ditemukan")
    return results[0]


@router.post("/permohonan/hasil/{berkas_id}/download", response_class=FileResponse)
def download_result(
    berkas_id: int,
    payload: StatusLookup,
    session: Annotated[Session, Depends(get_db)],
) -> FileResponse:
    request = session.exec(
        select(PermohonanInformasi).where(
            PermohonanInformasi.ticket_number == payload.ticket_number,
            PermohonanInformasi.nik == payload.nik,
        )
    ).first()
    if not request:
        raise HTTPException(status_code=404, detail="Berkas tidak ditemukan")
    file = session.get(BerkasDokumen, berkas_id)
    if (
        not file
        or file.permohonan_id != request.id
        or file.jenis_berkas != "result"
        or request.status != "approved"
    ):
        raise HTTPException(status_code=404, detail="Berkas tidak ditemukan")
    return _file_response(file)


@router.post(
    "/keberatan", response_model=ObjectionSubmissionRead, status_code=status.HTTP_201_CREATED
)
async def submit_objection(
    session: Annotated[Session, Depends(get_db)],
    nama_lengkap: Annotated[str, Form()],
    alamat: Annotated[str, Form()],
    no_telpon: Annotated[str, Form()],
    email: Annotated[str, Form()],
    nomor_permohonan: Annotated[str, Form()],
    jenis_keberatan: Annotated[str, Form()],
    alasan_keberatan: Annotated[str, Form()],
    kasus_posisi: Annotated[str, Form()],
    pernyataan_disetujui: Annotated[bool, Form()],
    file_pendukung: Annotated[UploadFile | None, File()] = None,
    file_ktp: Annotated[UploadFile | None, File()] = None,
) -> ObjectionSubmissionRead:
    if not pernyataan_disetujui:
        raise HTTPException(status_code=422, detail="Pernyataan wajib disetujui")

    try:
        draft = ObjectionDraft.model_validate(
            {
                "nomor_permohonan": nomor_permohonan,
                "nama_lengkap": nama_lengkap,
                "email": email,
                "alamat": alamat,
                "no_telpon": no_telpon,
                "jenis_keberatan": jenis_keberatan,
                "alasan_keberatan": alasan_keberatan,
                "kasus_posisi": kasus_posisi,
            }
        )
    except ValidationError as exc:
        raise HTTPException(status_code=422, detail=str(exc.errors())) from exc

    validated_file = (
        await validate_upload(file_pendukung, OBJECTION_POLICY, "pendukung")
        if file_pendukung and file_pendukung.filename
        else None
    )
    validated_ktp = (
        await validate_upload(file_ktp, OBJECTION_KTP_POLICY, "KTP")
        if file_ktp and file_ktp.filename
        else None
    )
    try:
        objection = ObjectionService.create(
            session,
            CreateObjectionCommand(
                draft=draft,
                ktp_upload=validated_ktp,
                supporting_upload=validated_file,
            ),
        )
    except ObjectionNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ObjectionAlreadyExistsError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc

    return ObjectionSubmissionRead(
        id=objection.id,
        ticket_number=objection.ticket_number,
        status="pending",
        created_at=objection.created_at,
    )


@router.get("/data-permohonan", response_model=PublicArchiveList)
def completed_request_archive(
    session: Annotated[Session, Depends(get_db)],
    page: int = 1,
    page_size: int = 10,
    search: str | None = None,
    decision: str = "all",
    year: str | None = None,
) -> PublicArchiveList:
    try:
        return ReportingService.public_archive(
            session,
            page=page,
            page_size=page_size,
            search=search,
            decision=decision,
            year=year,
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
