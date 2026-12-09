import type { DataSource } from "typeorm";
import { AppError } from "./errors";

export async function resolveActiveInstitution(dataSource: DataSource, institutionId?: string) {
  if (!institutionId) return { institutionId: null, institutionSlug: null };
  const [row] = await dataSource.query<Array<{ slug: string; status: string }>>(
    "select slug::text as slug, status from public.institutions where id = $1",
    [institutionId],
  );
  if (!row) throw new AppError(404, "PLATFORM_OWNER_INVALID");
  if (row.status !== "active") throw new AppError(409, "PLATFORM_OWNER_INACTIVE");
  return { institutionId, institutionSlug: row.slug };
}

