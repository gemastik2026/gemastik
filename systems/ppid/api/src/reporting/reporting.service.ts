import { Injectable } from "@nestjs/common";
import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource } from "typeorm";
import { JAKARTA_OFFSET_MS, escapeLike, jakartaDate, jakartaDateKey } from "../common/date-ticket";
import { PpidHttpError } from "../common/errors";
import { InformationRequestEntity } from "../information-requests/information-request.entity";
import { ObjectionEntity } from "../objections/objection.entity";

export type PublicArchiveResult = {
  items: InformationRequestEntity[];
  total: number;
  page: number;
  page_size: number;
  years: number[];
};

export type DashboardSummaryResult = {
  total: number;
  pending: number;
  in_progress: number;
  approved: number;
  rejected: number;
  objections_total: number;
  objections_pending: number;
  objections_in_progress: number;
  objections_responded: number;
};

type PerformanceMetric = {
  average_seconds: number | null;
  count: number;
};

type ServicePerformance = {
  first_response: PerformanceMetric;
  resolution: PerformanceMetric;
};

export type DashboardPerformanceResult = {
  days: number;
  period: {
    start: Date;
    end: Date;
  };
  requests: ServicePerformance;
  objections: ServicePerformance;
};

const PERFORMANCE_DAYS = [7, 30, 90] as const;

function isPerformanceDays(days: number): days is (typeof PERFORMANCE_DAYS)[number] {
  return PERFORMANCE_DAYS.some((value) => value === days);
}

function performanceStart(reference: Date, days: number): Date {
  const shifted = new Date(reference.getTime() + JAKARTA_OFFSET_MS);
  const todayUtc = Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate());
  const firstDayUtc = todayUtc - (days - 1) * 24 * 60 * 60 * 1000;
  return new Date(firstDayUtc - JAKARTA_OFFSET_MS);
}

function toMetric(
  row: { count: number; average_seconds: number | null } | undefined,
): PerformanceMetric {
  const count = row?.count ?? 0;
  if (count === 0 || row?.average_seconds === null || row?.average_seconds === undefined) {
    return { average_seconds: null, count: 0 };
  }
  return { average_seconds: row.average_seconds, count };
}

@Injectable()
export class ReportingService {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  async publicArchive(options: {
    page: number;
    pageSize: number;
    search?: string | undefined;
    decision: string;
    year?: string | undefined;
  }): Promise<PublicArchiveResult> {
    const { page, pageSize, search, decision, year } = options;
    if (page < 1 || pageSize < 1 || pageSize > 100) {
      throw new PpidHttpError(422, "Parameter pagination tidak valid");
    }
    if (!["all", "approved", "rejected"].includes(decision)) {
      throw new PpidHttpError(422, "Keputusan tidak valid");
    }

    let selectedYear: number | null = null;
    if (year && year !== "all") {
      selectedYear = Number(year);
      if (!Number.isInteger(selectedYear) || selectedYear < 2000 || selectedYear > 2100) {
        throw new PpidHttpError(422, "Tahun tidak valid");
      }
    }

    const builder = this.dataSource
      .getRepository(InformationRequestEntity)
      .createQueryBuilder("request")
      .where("request.status IN (:...terminalStatuses)", {
        terminalStatuses: ["approved", "rejected"],
      })
      .andWhere("request.processed_at IS NOT NULL");

    if (decision !== "all") {
      builder.andWhere("request.status = :decision", { decision });
    }
    if (search?.trim()) {
      const pattern = `%${escapeLike(search.trim().toLowerCase())}%`;
      builder.andWhere(
        "(LOWER(request.ticket_number) LIKE :pattern OR " +
          "LOWER(request.rincian_informasi) LIKE :pattern)",
        { pattern },
      );
    }
    if (selectedYear !== null) {
      builder
        .andWhere("request.processed_at >= :first", {
          first: jakartaDate(selectedYear, 1, 1),
        })
        .andWhere("request.processed_at < :after", {
          after: jakartaDate(selectedYear + 1, 1, 1),
        });
    }

    const total = await builder.getCount();
    const items = await builder
      .orderBy("request.processed_at", "DESC")
      .addOrderBy("request.id", "DESC")
      .skip((page - 1) * pageSize)
      .take(pageSize)
      .getMany();

    const processed = await this.dataSource
      .getRepository(InformationRequestEntity)
      .createQueryBuilder("request")
      .select("request.processed_at", "processed_at")
      .where("request.status IN (:...terminalStatuses)", {
        terminalStatuses: ["approved", "rejected"],
      })
      .andWhere("request.processed_at IS NOT NULL")
      .getRawMany<{ processed_at: Date }>();

    const years = [
      ...new Set(
        processed.map((row) => Number(jakartaDateKey(new Date(row.processed_at)).slice(0, 4))),
      ),
    ].sort((left, right) => right - left);

    return {
      items,
      total,
      page,
      page_size: pageSize,
      years,
    };
  }

  async dashboardSummary(): Promise<DashboardSummaryResult> {
    const requestRepository = this.dataSource.getRepository(InformationRequestEntity);
    const objectionRepository = this.dataSource.getRepository(ObjectionEntity);

    const [
      total,
      pending,
      inProgress,
      approved,
      rejected,
      objectionsTotal,
      objectionsPending,
      objectionsInProgress,
      objectionsResponded,
    ] = await Promise.all([
      requestRepository.count(),
      requestRepository.count({ where: { status: "pending" } }),
      requestRepository.count({ where: { status: "in_progress" } }),
      requestRepository.count({ where: { status: "approved" } }),
      requestRepository.count({ where: { status: "rejected" } }),
      objectionRepository.count(),
      objectionRepository.count({ where: { status: "pending" } }),
      objectionRepository.count({ where: { status: "in_progress" } }),
      objectionRepository.count({ where: { status: "responded" } }),
    ]);

    return {
      total,
      pending,
      in_progress: inProgress,
      approved,
      rejected,
      objections_total: objectionsTotal,
      objections_pending: objectionsPending,
      objections_in_progress: objectionsInProgress,
      objections_responded: objectionsResponded,
    };
  }

  async dashboardPerformance(days: number): Promise<DashboardPerformanceResult> {
    if (!isPerformanceDays(days)) {
      throw new PpidHttpError(422, "Periode kinerja tidak valid");
    }

    const reference = new Date();
    const start = performanceStart(reference, days);
    const [requestFirstResponse, requestResolution, objectionFirstResponse, objectionResolution] =
      await Promise.all([
        this.performanceMetric("ppid.permohonan_informasi", "first_responded_at", start, reference),
        this.performanceMetric("ppid.permohonan_informasi", "processed_at", start, reference, [
          "approved",
          "rejected",
        ]),
        this.performanceMetric("ppid.keberatan_informasi", "first_responded_at", start, reference),
        this.performanceMetric("ppid.keberatan_informasi", "processed_at", start, reference, [
          "responded",
        ]),
      ]);

    return {
      days,
      period: { start, end: reference },
      requests: {
        first_response: toMetric(requestFirstResponse),
        resolution: toMetric(requestResolution),
      },
      objections: {
        first_response: toMetric(objectionFirstResponse),
        resolution: toMetric(objectionResolution),
      },
    };
  }

  private async performanceMetric(
    table: "ppid.permohonan_informasi" | "ppid.keberatan_informasi",
    column: "first_responded_at" | "processed_at",
    start: Date,
    end: Date,
    statuses?: string[],
  ): Promise<{ count: number; average_seconds: number | null } | undefined> {
    const rows = await this.dataSource.query<
      Array<{ count: number; average_seconds: number | null }>
    >(
      `SELECT COUNT(*)::int AS count,
              AVG(EXTRACT(EPOCH FROM (${column} - created_at)))::double precision AS average_seconds
         FROM ${table}
        WHERE ${column} IS NOT NULL
          AND ${column} >= $1
          AND ${column} <= $2
          ${statuses ? "AND status = ANY($3)" : ""}`,
      statuses ? [start, end, statuses] : [start, end],
    );
    return rows[0];
  }

  async activity(
    days: number,
  ): Promise<Array<{ date: string; requests: number; objections: number }>> {
    if (days < 1 || days > 90) {
      throw new PpidHttpError(422, "Rentang hari harus antara 1 dan 90");
    }

    const now = new Date();
    const shifted = new Date(now.getTime() + JAKARTA_OFFSET_MS);
    const todayUtc = Date.UTC(
      shifted.getUTCFullYear(),
      shifted.getUTCMonth(),
      shifted.getUTCDate(),
    );
    const firstDayUtc = todayUtc - (days - 1) * 24 * 60 * 60 * 1000;
    const firstInstant = new Date(firstDayUtc - JAKARTA_OFFSET_MS);

    const requestDates = await this.dataSource
      .getRepository(InformationRequestEntity)
      .createQueryBuilder("request")
      .select("request.created_at", "created_at")
      .where("request.created_at >= :firstInstant", { firstInstant })
      .getRawMany<{ created_at: Date }>();
    const objectionDates = await this.dataSource
      .getRepository(ObjectionEntity)
      .createQueryBuilder("objection")
      .select("objection.created_at", "created_at")
      .where("objection.created_at >= :firstInstant", { firstInstant })
      .getRawMany<{ created_at: Date }>();

    const counts = new Map<string, { requests: number; objections: number }>();
    for (let index = 0; index < days; index++) {
      const day = new Date(firstDayUtc + index * 24 * 60 * 60 * 1000);
      counts.set(day.toISOString().slice(0, 10), {
        requests: 0,
        objections: 0,
      });
    }

    for (const [key, values] of [
      ["requests", requestDates],
      ["objections", objectionDates],
    ] as const) {
      for (const value of values) {
        const dateKey = jakartaDateKey(new Date(value.created_at));
        const bucket = counts.get(dateKey);
        if (bucket) bucket[key] += 1;
      }
    }

    return [...counts.entries()].map(([date, count]) => ({
      date,
      requests: count.requests,
      objections: count.objections,
    }));
  }

  async recentRequests(limit: number): Promise<InformationRequestEntity[]> {
    if (limit < 1 || limit > 20) throw new PpidHttpError(422, "Limit tidak valid");
    return this.dataSource.getRepository(InformationRequestEntity).find({
      order: { created_at: "DESC", id: "DESC" },
      take: limit,
    });
  }

  async recentObjections(limit: number): Promise<ObjectionEntity[]> {
    if (limit < 1 || limit > 20) throw new PpidHttpError(422, "Limit tidak valid");
    return this.dataSource.getRepository(ObjectionEntity).find({
      order: { created_at: "DESC", id: "DESC" },
      take: limit,
    });
  }
}
