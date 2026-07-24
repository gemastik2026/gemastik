from __future__ import annotations

from datetime import datetime, timezone
from zoneinfo import ZoneInfo

from sqlalchemy import func, or_
from sqlmodel import Session, select

from app.models.keberatan import KeberatanInformasi
from app.models.permohonan import PermohonanInformasi
from app.schemas.portal import DashboardSummary, PublicArchiveList

JAKARTA_TZ = ZoneInfo("Asia/Jakarta")


def _escape_like(value: str) -> str:
    return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


class ReportingService:
    @staticmethod
    def public_archive(
        session: Session,
        *,
        page: int = 1,
        page_size: int = 10,
        search: str | None = None,
        decision: str = "all",
        year: str | None = None,
    ) -> PublicArchiveList:
        if page < 1 or page_size < 1 or page_size > 100:
            raise ValueError("Parameter pagination tidak valid")
        if decision not in {"all", "approved", "rejected"}:
            raise ValueError("Keputusan tidak valid")

        selected_year: int | None = None
        if year and year != "all":
            try:
                selected_year = int(year)
            except ValueError as exc:
                raise ValueError("Tahun tidak valid") from exc
            if selected_year < 2000 or selected_year > 2100:
                raise ValueError("Tahun tidak valid")

        filters = [
            PermohonanInformasi.status.in_(("approved", "rejected")),
            PermohonanInformasi.processed_at.is_not(None),
        ]
        if decision != "all":
            filters.append(PermohonanInformasi.status == decision)
        if search and (query := search.strip()):
            pattern = f"%{_escape_like(query.lower())}%"
            filters.append(
                or_(
                    func.lower(PermohonanInformasi.ticket_number).like(
                        pattern,
                        escape="\\",
                    ),
                    func.lower(PermohonanInformasi.rincian_informasi).like(
                        pattern,
                        escape="\\",
                    ),
                )
            )
        if selected_year is not None:
            first = datetime(
                selected_year,
                1,
                1,
                tzinfo=JAKARTA_TZ,
            ).astimezone(timezone.utc)
            after = datetime(
                selected_year + 1,
                1,
                1,
                tzinfo=JAKARTA_TZ,
            ).astimezone(timezone.utc)
            filters.extend(
                (
                    PermohonanInformasi.processed_at >= first,
                    PermohonanInformasi.processed_at < after,
                )
            )

        statement = select(PermohonanInformasi).where(*filters)
        count_statement = select(func.count(PermohonanInformasi.id)).where(*filters)
        total = int(session.exec(count_statement).one())
        items = list(
            session.exec(
                statement.order_by(
                    PermohonanInformasi.processed_at.desc(),
                    PermohonanInformasi.id.desc(),
                )
                .offset((page - 1) * page_size)
                .limit(page_size)
            ).all()
        )
        processed_values = session.exec(
            select(PermohonanInformasi.processed_at).where(
                PermohonanInformasi.status.in_(("approved", "rejected")),
                PermohonanInformasi.processed_at.is_not(None),
            )
        ).all()
        years = sorted(
            {
                (
                    value.replace(tzinfo=timezone.utc)
                    if value.tzinfo is None
                    else value
                )
                .astimezone(JAKARTA_TZ)
                .year
                for value in processed_values
                if value is not None
            },
            reverse=True,
        )
        return PublicArchiveList(
            items=items,
            total=total,
            page=page,
            page_size=page_size,
            years=years,
        )

    @staticmethod
    def dashboard_summary(session: Session) -> DashboardSummary:
        def count_requests(request_status: str | None = None) -> int:
            statement = select(func.count(PermohonanInformasi.id))
            if request_status:
                statement = statement.where(
                    PermohonanInformasi.status == request_status
                )
            return int(session.exec(statement).one())

        def count_objections(objection_status: str | None = None) -> int:
            statement = select(func.count(KeberatanInformasi.id))
            if objection_status:
                statement = statement.where(
                    KeberatanInformasi.status == objection_status
                )
            return int(session.exec(statement).one())

        return DashboardSummary(
            total=count_requests(),
            pending=count_requests("pending"),
            approved=count_requests("approved"),
            rejected=count_requests("rejected"),
            objections_total=count_objections(),
            objections_pending=count_objections("pending"),
            objections_responded=count_objections("responded"),
        )
