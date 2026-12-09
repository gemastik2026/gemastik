from __future__ import annotations

import hashlib
import json
import secrets
from datetime import datetime, timezone
from pathlib import Path

from fastapi import Depends, FastAPI, HTTPException, Query, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from sqlalchemy import func
from sqlmodel import Session, select

from .config import settings
from .db import build_engine, init_db
from .domain import SERVICE_CATALOG, service_definition, validate_draft
from .documents import (
    DocumentInputError,
    document_path,
    persist_documents,
    remove_persisted_documents,
)
from .models import AdminUser, Application, ApplicationEvent, now_utc
from .schemas import (
    AdminApplicationPage,
    AdminDecision,
    AdminRead,
    DraftRequest,
    LoginRequest,
    StatusRequest,
)
from .security import (
    bootstrap_admin,
    check_login_rate_limit,
    create_access_token,
    get_current_admin,
    require_integration_token,
    require_trusted_origin,
    verify_password,
)


def _request_hash(service_code: str, body: DraftRequest) -> str:
    canonical = json.dumps(
        {"service_code": service_code, **body.model_dump(mode="json")},
        sort_keys=True,
        separators=(",", ":"),
    )
    return hashlib.sha256(canonical.encode()).hexdigest()


def _safe_name(payload: dict[str, object]) -> str:
    name = str(payload.get("applicant_name", "Pemohon"))
    return name[:1] + "***" if name else "Pemohon"


def _event_payload(event: ApplicationEvent, include_actor: bool = False) -> dict[str, object]:
    result: dict[str, object] = {
        "status": event.status,
        "reason": event.reason,
        "created_at": event.created_at.isoformat(),
    }
    if include_actor:
        result["actor_admin_id"] = event.actor_admin_id
    return result


def _safe_application(
    application: Application,
    events: list[ApplicationEvent],
    *,
    detail: bool = False,
    admin: AdminUser | None = None,
) -> dict[str, object]:
    payload = json.loads(application.payload_json)
    result: dict[str, object] = {
        "ticket_number": application.ticket_number,
        "service_code": application.service_code,
        "status": application.status,
        "applicant": _safe_name(payload),
        "created_at": application.created_at.isoformat(),
        "updated_at": application.updated_at.isoformat(),
        "events": [_event_payload(event, include_actor=detail) for event in events],
    }
    if detail:
        result["payload"] = payload
        result["documents"] = [
            {
                **{
                    key: document.get(key)
                    for key in ("field_key", "filename", "mime_type", "size_bytes")
                },
                **({"document_id": document["document_id"]} if document.get("document_id") else {}),
            }
            for document in json.loads(application.documents_json)
        ]
        if admin is not None:
            result["admin_context"] = {"id": admin.id, "username": admin.username}
    return result


def _application_events(session: Session, application_id: str) -> list[ApplicationEvent]:
    return list(
        session.exec(
            select(ApplicationEvent)
            .where(ApplicationEvent.application_id == application_id)
            .order_by(ApplicationEvent.created_at, ApplicationEvent.id)
        ).all()
    )


def _status_page(
    applications: list[Application],
    *,
    page: int,
    page_size: int,
    total_items: int,
    session: Session,
) -> dict[str, object]:
    return {
        "items": [
            _safe_application(application, _application_events(session, application.id))
            for application in applications
        ],
        "page": page,
        "page_size": page_size,
        "total_items": total_items,
        "total_pages": (total_items + page_size - 1) // page_size if total_items else 0,
    }


def _lookup_status(request: Request, body: StatusRequest) -> dict[str, object]:
    with Session(request.app.state.engine) as session:
        if body.ticket_number:
            application = session.exec(
                select(Application).where(
                    Application.ticket_number == body.ticket_number.strip().upper(),
                )
            ).first()
            if application is None:
                return _status_page([], page=1, page_size=1, total_items=0, session=session)
            return _status_page([application], page=1, page_size=1, total_items=1, session=session)

        page = body.page or 1
        page_size = body.page_size or 5
        nik = body.nik.strip() if body.nik else ""
        total_items = session.exec(
            select(func.count(Application.id)).where(Application.nik == nik)
        ).one()
        applications = list(
            session.exec(
                select(Application)
                .where(Application.nik == nik)
                .order_by(Application.created_at.desc(), Application.id.desc())
                .offset((page - 1) * page_size)
                .limit(page_size)
            ).all()
        )
        return _status_page(
            applications,
            page=page,
            page_size=page_size,
            total_items=total_items,
            session=session,
        )


def _create_application(
    request: Request, service_code: str, body: DraftRequest
) -> dict[str, object]:
    if service_definition(service_code) is None:
        raise HTTPException(status_code=404, detail="Layanan tidak ditemukan")
    idempotency_key = request.headers.get("Idempotency-Key", "").strip()
    if not idempotency_key or len(idempotency_key) > 100:
        raise HTTPException(status_code=400, detail="Idempotency-Key wajib diisi")
    request_hash = _request_hash(service_code, body)
    with Session(request.app.state.engine) as session:
        existing = session.exec(
            select(Application).where(Application.idempotency_key == idempotency_key)
        ).first()
        if existing:
            if existing.request_hash != request_hash:
                raise HTTPException(
                    status_code=409, detail="Idempotency-Key sudah dipakai untuk payload lain"
                )
            return {"status": "duplicate", "ticket_number": existing.ticket_number}
        validation = validate_draft(
            service_code, body.payload, [document.model_dump() for document in body.documents]
        )
        if not validation["valid"]:
            raise HTTPException(status_code=422, detail=validation)
        ticket = f"DPM-{datetime.now(timezone.utc):%Y}-{secrets.token_hex(4).upper()}"
        nik = body.payload.get("nik")
        stored_nik = (
            nik.strip()
            if isinstance(nik, str) and len(nik.strip()) == 16 and nik.strip().isdigit()
            else None
        )
        application = Application(
            ticket_number=ticket,
            service_code=service_code,
            nik=stored_nik,
            request_hash=request_hash,
            idempotency_key=idempotency_key,
            payload_json=json.dumps(body.payload, sort_keys=True),
            documents_json="[]",
        )
        stored_documents: list[dict[str, object]] = []
        try:
            stored_documents = persist_documents(
                request.app.state.document_storage_dir, application.id, body.documents
            )
            application.documents_json = json.dumps(stored_documents, sort_keys=True)
            session.add(application)
            session.add(
                ApplicationEvent(
                    application_id=application.id, status="submitted", reason="Pengajuan diterima"
                )
            )
            session.commit()
        except DocumentInputError as error:
            remove_persisted_documents(request.app.state.document_storage_dir, stored_documents)
            raise HTTPException(status_code=422, detail="Berkas tidak valid") from error
        except Exception:
            remove_persisted_documents(request.app.state.document_storage_dir, stored_documents)
            raise
        return {"status": "submitted", "ticket_number": ticket}


def create_app(
    *,
    engine=None,
    integration_token: str | None = None,
    admin_username: str | None = None,
    admin_password: str | None = None,
    session_secret: str | None = None,
    session_expire_minutes: int | None = None,
    admin_origins: list[str] | None = None,
    cookie_secure: bool | None = None,
    cookie_samesite: str | None = None,
    cookie_domain: str | None = None,
    document_storage_dir: str | None = None,
) -> FastAPI:
    app = FastAPI(title="Sistem DPMPTSP Bojonegoro", version="0.2.0")
    app.add_middleware(
        CORSMiddleware,
        allow_origins=admin_origins if admin_origins is not None else list(settings.admin_origins),
        allow_credentials=True,
        allow_methods=["GET", "POST", "OPTIONS"],
        allow_headers=["Content-Type", "Accept"],
    )
    app.state.engine = engine or build_engine(settings.database_url)
    app.state.integration_token = integration_token or settings.integration_token
    app.state.admin_username = settings.admin_username if admin_username is None else admin_username
    app.state.admin_password = settings.admin_password if admin_password is None else admin_password
    app.state.session_secret = session_secret or settings.session_secret
    app.state.session_expire_minutes = session_expire_minutes or settings.session_expire_minutes
    app.state.admin_origins = list(
        admin_origins if admin_origins is not None else settings.admin_origins
    )
    app.state.cookie_secure = settings.cookie_secure if cookie_secure is None else cookie_secure
    app.state.cookie_samesite = cookie_samesite or settings.cookie_samesite
    app.state.cookie_domain = cookie_domain if cookie_domain is not None else settings.cookie_domain
    app.state.document_storage_dir = Path(document_storage_dir or settings.document_storage_dir)
    app.state.document_storage_dir.mkdir(parents=True, exist_ok=True)
    app.state.login_rate_limit_per_minute = settings.login_rate_limit_per_minute
    app.state.login_attempts = {}
    init_db(app.state.engine)
    bootstrap_admin(app.state.engine, app.state.admin_username, app.state.admin_password)

    @app.get("/api/health")
    def health() -> dict[str, str]:
        return {"status": "ok"}

    @app.post(
        "/api/auth/login", response_model=AdminRead, dependencies=[Depends(require_trusted_origin)]
    )
    def login(body: LoginRequest, request: Request, response: Response) -> AdminRead:
        check_login_rate_limit(request)
        with Session(request.app.state.engine) as session:
            admin = session.exec(
                select(AdminUser).where(AdminUser.username == body.username.strip())
            ).first()
            if (
                admin is None
                or not admin.is_active
                or not verify_password(body.password, admin.hashed_password)
            ):
                raise HTTPException(status_code=401, detail="Username atau password salah")
            token = create_access_token(
                admin.username,
                request.app.state.session_secret,
                request.app.state.session_expire_minutes,
            )
            response.set_cookie(
                "access_token",
                token,
                max_age=request.app.state.session_expire_minutes * 60,
                httponly=True,
                secure=request.app.state.cookie_secure,
                samesite=request.app.state.cookie_samesite,
                domain=request.app.state.cookie_domain,
                path="/",
            )
            return AdminRead(id=admin.id, username=admin.username)

    @app.get("/api/auth/me", response_model=AdminRead)
    def me(admin: AdminUser = Depends(get_current_admin)) -> AdminRead:
        return AdminRead(id=admin.id, username=admin.username)

    @app.post("/api/auth/logout", dependencies=[Depends(require_trusted_origin)])
    def logout(request: Request, response: Response) -> dict[str, str]:
        response.delete_cookie(
            "access_token",
            domain=request.app.state.cookie_domain,
            path="/",
            secure=request.app.state.cookie_secure,
            httponly=True,
            samesite=request.app.state.cookie_samesite,
        )
        return {"message": "Logout berhasil"}

    @app.get("/integration/v1/services", dependencies=[Depends(require_integration_token)])
    def services() -> list[dict[str, object]]:
        return [
            {key: value for key, value in service.items() if key not in {"fields", "documents"}}
            for service in SERVICE_CATALOG
        ]

    @app.get(
        "/integration/v1/services/{service_code}/requirements",
        dependencies=[Depends(require_integration_token)],
    )
    def requirements(service_code: str) -> dict[str, object]:
        service = service_definition(service_code)
        if service is None:
            raise HTTPException(status_code=404, detail="Layanan tidak ditemukan")
        return service

    @app.post(
        "/integration/v1/{service_code}/validate", dependencies=[Depends(require_integration_token)]
    )
    def validate(service_code: str, request: DraftRequest) -> dict[str, object]:
        return validate_draft(
            service_code, request.payload, [document.model_dump() for document in request.documents]
        )

    @app.post("/integration/v1/status", dependencies=[Depends(require_integration_token)])
    def lookup_status(request: Request, body: StatusRequest) -> dict[str, object]:
        return _lookup_status(request, body)

    @app.post("/integration/v1/{service_code}", dependencies=[Depends(require_integration_token)])
    def submit(service_code: str, request: Request, body: DraftRequest) -> dict[str, object]:
        return _create_application(request, service_code, body)

    @app.get("/api/admin/dashboard/summary", dependencies=[Depends(get_current_admin)])
    def dashboard_summary(request: Request) -> dict[str, int]:
        with Session(request.app.state.engine) as session:
            applications = session.exec(select(Application)).all()
            counts = {"submitted": 0, "under_review": 0, "approved": 0, "rejected": 0}
            for application in applications:
                counts[application.status] = counts.get(application.status, 0) + 1
            return {
                "total": len(applications),
                "queued": counts["submitted"],
                "under_review": counts["under_review"],
                "approved": counts["approved"],
                "rejected": counts["rejected"],
            }

    @app.get(
        "/api/admin/applications",
        response_model=AdminApplicationPage,
        dependencies=[Depends(get_current_admin)],
    )
    def admin_applications(
        request: Request,
        status_filter: str | None = Query(default=None, alias="status"),
        service_code: str | None = None,
        search: str | None = None,
        page: int = Query(default=1, ge=1),
        page_size: int = Query(default=25, ge=1, le=50),
    ) -> dict[str, object]:
        with Session(request.app.state.engine) as session:
            statement = select(Application).order_by(Application.updated_at.desc())
            if status_filter:
                statement = statement.where(
                    Application.status.in_(
                        {item.strip() for item in status_filter.split(",") if item.strip()}
                    )
                )
            if service_code:
                statement = statement.where(Application.service_code == service_code)
            applications = list(session.exec(statement).all())
            if search and search.strip():
                needle = search.strip().lower()
                applications = [
                    application
                    for application in applications
                    if needle in application.ticket_number.lower()
                    or needle in _safe_name(json.loads(application.payload_json)).lower()
                ]
            total = len(applications)
            start = (page - 1) * page_size
            return {
                "items": [
                    _safe_application(application, [])
                    for application in applications[start : start + page_size]
                ],
                "total": total,
                "page": page,
                "page_size": page_size,
            }

    @app.get("/api/admin/applications/{ticket_number}", dependencies=[Depends(get_current_admin)])
    def admin_application_detail(
        request: Request, ticket_number: str, admin: AdminUser = Depends(get_current_admin)
    ) -> dict[str, object]:
        with Session(request.app.state.engine) as session:
            application = session.exec(
                select(Application).where(
                    Application.ticket_number == ticket_number.strip().upper()
                )
            ).first()
            if application is None:
                raise HTTPException(status_code=404, detail="Permohonan tidak ditemukan")
            events = session.exec(
                select(ApplicationEvent)
                .where(ApplicationEvent.application_id == application.id)
                .order_by(ApplicationEvent.created_at)
            ).all()
            return _safe_application(application, list(events), detail=True, admin=admin)

    @app.get(
        "/api/admin/applications/{ticket_number}/documents/{document_id}",
        dependencies=[Depends(get_current_admin)],
    )
    def admin_application_document(
        request: Request, ticket_number: str, document_id: str
    ) -> FileResponse:
        with Session(request.app.state.engine) as session:
            application = session.exec(
                select(Application).where(
                    Application.ticket_number == ticket_number.strip().upper()
                )
            ).first()
            if application is None:
                raise HTTPException(status_code=404, detail="Berkas tidak ditemukan")
            document = next(
                (
                    candidate
                    for candidate in json.loads(application.documents_json)
                    if candidate.get("document_id") == document_id
                ),
                None,
            )
            if document is None:
                raise HTTPException(status_code=404, detail="Berkas tidak ditemukan")
            path = document_path(request.app.state.document_storage_dir, document)
            if path is None or not path.is_file():
                raise HTTPException(status_code=404, detail="Berkas tidak ditemukan")
            return FileResponse(
                path,
                media_type=str(document.get("mime_type", "application/octet-stream")),
                filename=str(document.get("filename", "lampiran")),
            )

    @app.post(
        "/api/admin/applications/{ticket_number}/decision",
        dependencies=[Depends(require_trusted_origin)],
    )
    def admin_decision(
        request: Request,
        ticket_number: str,
        decision: AdminDecision,
        admin: AdminUser = Depends(get_current_admin),
        __: None = Depends(require_trusted_origin),
    ) -> dict[str, object]:
        reason = decision.reason.strip()
        if len(reason) < 3:
            raise HTTPException(status_code=422, detail={"reason": "Alasan wajib diisi"})
        with Session(request.app.state.engine) as session:
            application = session.exec(
                select(Application).where(
                    Application.ticket_number == ticket_number.strip().upper()
                )
            ).first()
            if application is None:
                raise HTTPException(status_code=404, detail="Permohonan tidak ditemukan")
            allowed = {"submitted": {"under_review"}, "under_review": {"approved", "rejected"}}
            if decision.status not in allowed.get(application.status, set()):
                raise HTTPException(status_code=409, detail="Perubahan status tidak diperbolehkan")
            application.status = decision.status
            application.updated_at = now_utc()
            session.add(application)
            session.add(
                ApplicationEvent(
                    application_id=application.id,
                    status=decision.status,
                    reason=reason,
                    actor_admin_id=admin.id,
                )
            )
            session.commit()
            events = session.exec(
                select(ApplicationEvent)
                .where(ApplicationEvent.application_id == application.id)
                .order_by(ApplicationEvent.created_at)
            ).all()
            return _safe_application(application, list(events), detail=True, admin=admin)

    return app


app = create_app()
