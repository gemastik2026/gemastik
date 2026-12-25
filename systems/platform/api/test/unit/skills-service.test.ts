import { describe, expect, it, vi } from "vitest";
import { instantiate } from "../helpers/runtime";
import { AppError } from "../../src/common/errors";
import { SkillsService, type SkillScope } from "../../src/skills/skills.service";

const GLOBAL_AGENT_ID = "00000000-0000-4000-8000-000000000001";
const institutionId = "60000000-0000-4000-8000-000000000001";
const skillId = "10000000-0000-4000-8000-000000000001";

const platformScope: SkillScope = {
  actorId: "80000000-0000-4000-8000-000000000001",
  portal: "platform",
  institutionId: null,
  institutionSlug: null,
};

const workspaceScope: SkillScope = {
  ...platformScope,
  portal: "workspace",
  institutionId,
  institutionSlug: "instansi",
};

function skillRow(overrides: Record<string, unknown> = {}) {
  return {
    id: skillId,
    name: "skill-uji",
    description: "Skill uji",
    instructions: "Instruksi",
    agent_id: GLOBAL_AGENT_ID,
    institution_id: institutionId,
    owner_scope: "institution",
    publication_status: "published",
    archived_at: null,
    package_id: null,
    package_revision_id: null,
    lock_version: 1,
    updated_at: "2026-12-25T00:00:00.000Z",
    created_at: "2026-12-25T00:00:00.000Z",
    institution_slug: "instansi",
    institution_name: "Instansi",
    institution_status: "active",
    ...overrides,
  };
}

function createService(rows: Array<Record<string, unknown>> = []) {
  const query = vi.fn((_sql: string, _params?: unknown[]) => Promise.resolve(rows));
  const service = instantiate(SkillsService, [{ query }, {}]);
  return { service, query };
}

async function callListRaw(
  service: SkillsService,
  scope: SkillScope,
  filters: unknown,
): Promise<unknown> {
  const method: unknown = Reflect.get(service, "list");
  if (typeof method !== "function") throw new Error("list tidak tersedia");
  const result: unknown = await Reflect.apply(method, service, [scope, filters]);
  return result;
}

describe("SkillsService.loadRows", () => {
  it("ignores non-string search values instead of calling string methods", async () => {
    const { service, query } = createService();

    const result = await callListRaw(service, platformScope, { search: 42 });

    expect(result).toEqual([]);
    expect(query).toHaveBeenCalledTimes(1);
    const [sql, params] = query.mock.calls[0] ?? [];
    expect(sql).not.toContain("ilike");
    expect(params).toEqual([GLOBAL_AGENT_ID]);
  });

  it("escapes LIKE wildcards and truncates long search values to 120 characters", async () => {
    const { service, query } = createService();

    await service.list(platformScope, { search: `%${"a".repeat(10_000)}` });

    const [, params] = query.mock.calls[0] ?? [];
    const pattern = params?.[1];
    expect(typeof pattern).toBe("string");
    expect(pattern).toBe(`%\\%${"a".repeat(119)}%`);
  });
});

describe("SkillsService access control", () => {
  it("hides platform-owned skills from institution workspaces", async () => {
    const { service } = createService([
      skillRow({ owner_scope: "platform", institution_id: null }),
    ]);

    const error = await service.detail(workspaceScope, skillId).then(
      () => null,
      (caught: unknown) => caught,
    );

    expect(error).toBeInstanceOf(AppError);
    if (!(error instanceof AppError)) throw new Error("Bukan AppError");
    expect(error.status).toBe(404);
    expect(error.code).toBe("SKILL_NOT_FOUND");
  });

  it("rejects platform scope bound to an institution", async () => {
    const { service } = createService([skillRow()]);

    const error = await service.detail({ ...platformScope, institutionId }, skillId).then(
      () => null,
      (caught: unknown) => caught,
    );

    expect(error).toBeInstanceOf(AppError);
    if (!(error instanceof AppError)) throw new Error("Bukan AppError");
    expect(error.status).toBe(403);
    expect(error.code).toBe("PLATFORM_ADMIN_REQUIRED");
  });
});
