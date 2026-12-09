"""FastAPI entry point for the service-focused PPID portal."""

import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy import func
from sqlalchemy.exc import SQLAlchemyError
from sqlmodel import Session, select

from app.api import admin, auth, integration, public
from app.core.config import settings
from app.crud.user import create_user_with_password
from app.db.database import engine
from app.models.user import User

logger = logging.getLogger(__name__)


def bootstrap_first_admin() -> None:
    username = settings.FIRST_ADMIN_USERNAME
    password = settings.FIRST_ADMIN_PASSWORD
    if bool(username) != bool(password):
        raise RuntimeError("FIRST_ADMIN_USERNAME dan FIRST_ADMIN_PASSWORD harus diatur bersama")

    from sqlmodel import SQLModel

    try:
        SQLModel.metadata.create_all(engine)
    except Exception as exc:
        logger.warning(f"Auto-create tables notice: {exc}")

    try:
        with Session(engine) as session:
            user_count = int(session.exec(select(func.count(User.id))).one())
            if user_count:
                return
            if username and password:
                create_user_with_password(session, username=username, password=password)
                logger.info("Akun administrator pertama berhasil dibuat")
                return
            message = (
                "Database belum memiliki admin; atur FIRST_ADMIN_USERNAME dan FIRST_ADMIN_PASSWORD"
            )
            if settings.ENVIRONMENT == "production":
                raise RuntimeError(message)
            logger.warning(message)
    except Exception as exc:
        logger.warning(f"Bootstrap admin notice: {exc}")


@asynccontextmanager
async def lifespan(app: FastAPI):
    if settings.ENVIRONMENT == "production":
        settings.require_secret_key()
        if not settings.COOKIE_SECURE:
            raise RuntimeError("COOKIE_SECURE wajib aktif di production")
    try:
        settings.UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
    except Exception as exc:
        logger.warning(f"Gagal membuat UPLOAD_DIR: {exc}")
    app.state.integration_token = settings.PPID_INTEGRATION_TOKEN
    bootstrap_first_admin()
    yield


app = FastAPI(
    title="Portal PPID",
    description="API layanan permohonan, keberatan, dan transparansi PPID",
    version="3.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    allow_headers=["Content-Type"],
)

app.include_router(auth.router, prefix="/api")
app.include_router(public.router, prefix="/api")
app.include_router(admin.router, prefix="/api")
app.include_router(integration.router)


@app.exception_handler(SQLAlchemyError)
async def handle_database_error(_: Request, __: SQLAlchemyError) -> JSONResponse:
    # Do not log the exception or bound SQL parameters: public submissions and
    # status lookups contain NIK and other private applicant data.
    logger.error("Operasi database gagal; detail sensitif disembunyikan")
    return JSONResponse(
        status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
        content={"detail": "Layanan sementara tidak tersedia. Silakan coba lagi."},
    )


@app.get("/api/health", tags=["health"])
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/", include_in_schema=False)
def root() -> dict[str, str]:
    return {"message": "Portal PPID API berjalan"}
