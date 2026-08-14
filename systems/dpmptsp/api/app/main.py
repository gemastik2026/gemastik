from __future__ import annotations

import hashlib
import json
import secrets
from datetime import datetime, timezone

from fastapi import Depends, FastAPI, HTTPException, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from sqlmodel import Session, select

from .config import settings
from .db import build_engine, init_db
from .domain import SERVICE_CATALOG, service_definition, validate_draft
from .models import AdminUser, Application, ApplicationEvent, now_utc
from .schemas import AdminRead, DraftRequest, LoginRequest, OfficerDecision, StatusRequest
from .security import (
    bootstrap_admin,
    check_login_rate_limit,
    create_access_token,
    get_current_admin,
    require_integration_token,
    require_officer_token,
    require_trusted_origin,
    verify_password,
)


def _request_hash(service_code: str, body: DraftRequest) -> str:
    canonical = json.dumps({"service_code": service_code, **body.model_dump(mode="json")}, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(canonical.encode()).hexdigest()


def _safe_name(payload: dict[str, object]) -> str:
    name = str(payload.get("applicant_name", "Pemohon"))
    return name[:1] + "***" if name else "Pemohon"


def _safe_application(application: Application, events: list[ApplicationEvent]) -> dict[str, object]:
    payload = json.loads(application.payload_json)
    return {
        "ticket_number": application.ticket_number,
        "service_code": application.service_code,
        "status": application.status,
        "applicant": _safe_name(payload),
        "created_at": application.created_at.isoformat(),
        "updated_at": application.updated_at.isoformat(),
        "events": [{"status": event.status, "reason": event.reason, "created_at": event.created_at.isoformat()} for event in events],
    }


def _lookup_status(request: Request, body: StatusRequest) -> dict[str, object]:
    with Session(request.app.state.engine) as session:
        application = session.exec(select(Application).where(Application.ticket_number == body.ticket_number.strip().upper())).first()
        if application is None or not secrets.compare_digest(application.verification_code, body.verification_code):
            raise HTTPException(status_code=404, detail="Permohonan tidak ditemukan")
        events = session.exec(select(ApplicationEvent).where(ApplicationEvent.application_id == application.id).order_by(ApplicationEvent.created_at)).all()
        return _safe_application(application, list(events))


def _create_application(request: Request, service_code: str, body: DraftRequest) -> dict[str, object]:
    if service_definition(service_code) is None:
        raise HTTPException(status_code=404, detail="Layanan tidak ditemukan")
    idempotency_key = request.headers.get("Idempotency-Key", "").strip()
    if not idempotency_key or len(idempotency_key) > 100:
        raise HTTPException(status_code=400, detail="Idempotency-Key wajib diisi")
    request_hash = _request_hash(service_code, body)
    with Session(request.app.state.engine) as session:
        existing = session.exec(select(Application).where(Application.idempotency_key == idempotency_key)).first()
        if existing:
            if existing.request_hash != request_hash:
                raise HTTPException(status_code=409, detail="Idempotency-Key sudah dipakai untuk payload lain")
            return {"status": "duplicate", "ticket_number": existing.ticket_number, "verification_code": existing.verification_code}
        validation = validate_draft(service_code, body.payload, [document.model_dump() for document in body.documents])
        if not validation["valid"]:
            raise HTTPException(status_code=422, detail=validation)
        ticket = f"DPM-{datetime.now(timezone.utc):%Y}-{secrets.token_hex(4).upper()}"
        verification_code = secrets.token_urlsafe(20)
        application = Application(ticket_number=ticket, service_code=service_code, request_hash=request_hash, idempotency_key=idempotency_key, verification_code=verification_code, payload_json=json.dumps(body.payload, sort_keys=True), documents_json=json.dumps([document.model_dump(mode="json") for document in body.documents], sort_keys=True))
        session.add(application)
        session.add(ApplicationEvent(application_id=application.id, status="submitted", reason="Pengajuan diterima"))
        session.commit()
        return {"status": "submitted", "ticket_number": ticket, "verification_code": verification_code}


def create_app(
    *,
    engine=None,
    integration_token: str | None = None,
    officer_token: str | None = None,
    admin_username: str | None = None,
    admin_password: str | None = None,
    session_secret: str | None = None,
    session_expire_minutes: int | None = None,
    admin_origins: list[str] | None = None,
    cookie_secure: bool | None = None,
    cookie_samesite: str | None = None,
    cookie_domain: str | None = None,
) -> FastAPI:
    app = FastAPI(title="Sistem DPMPTSP Bojonegoro", version="0.1.0")
    app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_methods=["GET", "POST", "OPTIONS"],
        allow_headers=["*"],
    )
    app.state.engine = engine or build_engine(settings.database_url)
    app.state.integration_token = integration_token or settings.integration_token
    app.state.officer_token = officer_token or ""
    app.state.admin_username = settings.admin_username if admin_username is None else admin_username
    app.state.admin_password = settings.admin_password if admin_password is None else admin_password
    app.state.session_secret = session_secret or settings.session_secret
    app.state.session_expire_minutes = session_expire_minutes or settings.session_expire_minutes
    app.state.admin_origins = list(admin_origins if admin_origins is not None else settings.admin_origins)
    app.state.cookie_secure = settings.cookie_secure if cookie_secure is None else cookie_secure
    app.state.cookie_samesite = cookie_samesite or settings.cookie_samesite
    app.state.cookie_domain = cookie_domain if cookie_domain is not None else settings.cookie_domain
    app.state.login_rate_limit_per_minute = settings.login_rate_limit_per_minute
    app.state.login_attempts = {}
    init_db(app.state.engine)
    bootstrap_admin(app.state.engine, app.state.admin_username, app.state.admin_password)

    @app.get("/api/health")
    def health() -> dict[str, str]:
        return {"status": "ok"}

    @app.post("/api/auth/login", response_model=AdminRead, dependencies=[Depends(require_trusted_origin)])
    def login(body: LoginRequest, request: Request, response: Response) -> AdminRead:
        check_login_rate_limit(request)
        with Session(request.app.state.engine) as session:
            admin = session.exec(select(AdminUser).where(AdminUser.username == body.username.strip())).first()
            if admin is None or not admin.is_active or not verify_password(body.password, admin.hashed_password):
                raise HTTPException(status_code=401, detail="Username atau password salah")
            token = create_access_token(admin.username, request.app.state.session_secret, request.app.state.session_expire_minutes)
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

    @app.get("/api/services")
    def services() -> list[dict[str, object]]:
        return [{key: value for key, value in service.items() if key not in {"fields", "documents"}} for service in SERVICE_CATALOG]

    @app.get("/api/services/{service_code}/requirements")
    def requirements(service_code: str) -> dict[str, object]:
        service = service_definition(service_code)
        if service is None:
            raise HTTPException(status_code=404, detail="Layanan tidak ditemukan")
        return service

    @app.post("/integration/v1/{service_code}/validate", dependencies=[Depends(require_integration_token)])
    def validate(service_code: str, request: DraftRequest) -> dict[str, object]:
        return validate_draft(service_code, request.payload, [document.model_dump() for document in request.documents])

    @app.post("/integration/v1/status", dependencies=[Depends(require_integration_token)])
    def lookup_status(request: Request, body: StatusRequest) -> dict[str, object]:
        return _lookup_status(request, body)

    @app.post("/api/public/status")
    def public_lookup_status(request: Request, body: StatusRequest) -> dict[str, object]:
        return _lookup_status(request, body)

    @app.post("/integration/v1/{service_code}", dependencies=[Depends(require_integration_token)])
    def submit(service_code: str, request: Request, body: DraftRequest) -> dict[str, object]:
        return _create_application(request, service_code, body)

    @app.post("/api/public/applications/{service_code}")
    def public_submit(service_code: str, request: Request, body: DraftRequest) -> dict[str, object]:
        return _create_application(request, service_code, body)

    @app.get("/api/officer/applications", dependencies=[Depends(require_officer_token)])
    def officer_applications(request: Request, status_filter: str | None = None) -> list[dict[str, object]]:
        with Session(request.app.state.engine) as session:
            statement = select(Application).order_by(Application.created_at.desc())
            if status_filter:
                statement = statement.where(Application.status == status_filter)
            applications = session.exec(statement).all()
            return [_safe_application(application, list(session.exec(select(ApplicationEvent).where(ApplicationEvent.application_id == application.id).order_by(ApplicationEvent.created_at)).all())) for application in applications]

    @app.post("/api/officer/applications/{ticket_number}/decision", dependencies=[Depends(require_officer_token)])
    def officer_decision(request: Request, ticket_number: str, decision: OfficerDecision) -> dict[str, object]:
        with Session(request.app.state.engine) as session:
            application = session.exec(select(Application).where(Application.ticket_number == ticket_number.strip().upper())).first()
            if application is None:
                raise HTTPException(status_code=404, detail="Permohonan tidak ditemukan")
            allowed = {"submitted": {"under_review"}, "under_review": {"approved", "rejected"}}
            if decision.status not in allowed.get(application.status, set()):
                raise HTTPException(status_code=409, detail="Perubahan status tidak diperbolehkan")
            application.status = decision.status
            application.updated_at = now_utc()
            session.add(application)
            session.add(ApplicationEvent(application_id=application.id, status=decision.status, reason=decision.reason))
            session.commit()
            events = session.exec(select(ApplicationEvent).where(ApplicationEvent.application_id == application.id).order_by(ApplicationEvent.created_at)).all()
            return _safe_application(application, list(events))

    return app


app = create_app()
