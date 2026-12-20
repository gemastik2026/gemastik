import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDataSource } from "../../src/database/data-source";
import type { DataSource } from "typeorm";
import { maybeValue } from "../helpers/runtime";

const url = process.env["DATABASE_URL_TEST"];
const databaseUrl = url ?? "";

describe.skipIf(!url)("federated knowledge access invariants", () => {
  let dataSource: DataSource;
  let adminId: string;
  let platformSpaceId: string;
  let ownInstitutionId: string;
  let otherInstitutionId: string;
  let otherSpaceId: string;
  let isolationSpaceId: string;
  const suffix = randomUUID().slice(0, 8);

  beforeAll(async () => {
    dataSource = createDataSource({ url: databaseUrl });
    await dataSource.initialize();
    const admin = await dataSource.query<Array<{ id: string }>>(
      `select id from public.profiles where global_role = 'platform_admin' order by created_at limit 1`,
    );
    adminId = requiredValue(admin[0]).id;
    if (!adminId) throw new Error("Synthetic access tests need one platform admin");
    const platform = await dataSource.query<Array<{ id: string }>>(
      `select id from public.knowledge_spaces where owner_scope = 'platform' limit 1`,
    );
    platformSpaceId = requiredValue(platform[0]).id;

    const institutions = await dataSource.query<Array<{ id: string }>>(
      `insert into public.institutions (name, slug, created_by)
       values ($1, $2, $3), ($4, $5, $3)
       returning id`,
      [
        `Uji Akses ${suffix}`,
        `uji-akses-${suffix}`,
        adminId,
        `Uji Lain ${suffix}`,
        `uji-lain-${suffix}`,
      ],
    );
    ownInstitutionId = requiredValue(institutions[0]).id;
    otherInstitutionId = requiredValue(institutions[1]).id;
    const spaces = await dataSource.query<Array<{ id: string }>>(
      `insert into public.knowledge_spaces (owner_scope, institution_id)
       values ('institution', $1) returning id`,
      [otherInstitutionId],
    );
    otherSpaceId = requiredValue(spaces[0]).id;
    const isolationSpace = await dataSource.query<Array<{ id: string }>>(
      `insert into public.knowledge_spaces (owner_scope, institution_id)
       values ('institution', $1) returning id`,
      [ownInstitutionId],
    );
    isolationSpaceId = requiredValue(isolationSpace[0]).id;
  });

  afterAll(async () => {
    const source = maybeValue(dataSource);
    if (source?.isInitialized) {
      await source.query(
        `delete from public.knowledge_spaces where institution_id = any($1::uuid[])`,
        [[ownInstitutionId, otherInstitutionId]],
      );
      await source.query(`delete from public.institutions where id = any($1::uuid[])`, [
        [ownInstitutionId, otherInstitutionId],
      ]);
      await source.destroy();
    }
  });

  it("keeps platform spaces public and an institution's own space readable", async () => {
    const globalRows = await dataSource.query<Array<{ id: string }>>(
      `select id from public.knowledge_authorized_spaces(null)`,
    );
    expect(globalRows.map((row) => row.id)).toContain(platformSpaceId);
    expect(globalRows.map((row) => row.id)).not.toContain(otherSpaceId);

    const ownRows = await dataSource.query<Array<{ id: string }>>(
      `select id from public.knowledge_authorized_spaces($1::uuid)`,
      [ownInstitutionId],
    );
    expect(ownRows.map((row) => row.id)).toContain(platformSpaceId);
    expect(ownRows.map((row) => row.id)).not.toContain(otherSpaceId);
  });

  it("requires an explicit approved policy before another institution is readable", async () => {
    await expect(
      dataSource.query(
        `select public.set_knowledge_space_public_read($1::uuid, true, null, 'tanpa approver')`,
        [otherSpaceId],
      ),
    ).rejects.toThrow();

    await dataSource.query(
      `select public.set_knowledge_space_public_read($1::uuid, true, $2::uuid, 'uji lintas instansi')`,
      [otherSpaceId, adminId],
    );
    const rows = await dataSource.query<Array<{ id: string }>>(
      `select id from public.knowledge_authorized_spaces($1::uuid)`,
      [ownInstitutionId],
    );
    expect(rows.map((row) => row.id)).toContain(otherSpaceId);

    await dataSource.query(`update public.institutions set status = 'inactive' where id = $1`, [
      otherInstitutionId,
    ]);
    const disabled = await dataSource.query<Array<{ id: string }>>(
      `select id from public.knowledge_authorized_spaces($1::uuid)`,
      [ownInstitutionId],
    );
    expect(disabled.map((row) => row.id)).not.toContain(otherSpaceId);
    await dataSource.query(`update public.institutions set status = 'active' where id = $1`, [
      otherInstitutionId,
    ]);
  });

  it("leases one active generation per space and releases every lease", async () => {
    const correlationId = randomUUID();
    await dataSource.query(
      `select public.ensure_knowledge_space_generation($1::uuid, $2::uuid, $3::text)`,
      [
        platformSpaceId,
        randomUUID(),
        `${randomUUID()}${randomUUID()}`.replace(/-/g, "").slice(0, 64),
      ],
    );
    const rows = await dataSource.query<
      Array<{ lease_id: string; generation_id: string; workspace_key: string }>
    >(
      `select * from public.acquire_knowledge_read_leases(
         $1::uuid[], $2::uuid, 60
       )`,
      [[platformSpaceId], correlationId],
    );
    expect(rows).toHaveLength(1);
    expect(requiredValue(rows[0]).workspace_key).toMatch(/^[a-f0-9]{64}$/);
    const renewed = await dataSource.query<Array<{ renew_knowledge_read_leases: number }>>(
      `select public.renew_knowledge_read_leases($1::uuid[], 60)`,
      [[requiredValue(rows[0]).lease_id]],
    );
    expect(requiredValue(renewed[0]).renew_knowledge_read_leases).toBe(1);

    await dataSource.query(`select public.release_knowledge_read_leases($1::uuid[])`, [
      [requiredValue(rows[0]).lease_id],
    ]);
    const lease = await dataSource.query<Array<{ released_at: Date | null }>>(
      `select released_at from public.knowledge_generation_read_leases where id = $1`,
      [requiredValue(rows[0]).lease_id],
    );
    expect(requiredValue(lease[0]).released_at).not.toBeNull();
  });

  it("keeps a leased generation pinned when the active pointer switches", async () => {
    const generationOne = randomUUID();
    const generationTwo = randomUUID();
    const key = () => `${randomUUID()}${randomUUID()}`.replace(/-/g, "").slice(0, 64);
    await dataSource.query(
      `select public.ensure_knowledge_space_generation($1::uuid, $2::uuid, $3::text)`,
      [isolationSpaceId, generationOne, key()],
    );
    const correlationId = randomUUID();
    const lease = await dataSource.query<Array<{ lease_id: string; generation_id: string }>>(
      `select lease_id, generation_id from public.acquire_knowledge_read_leases(
         $1::uuid[], $2::uuid, 60
       )`,
      [[isolationSpaceId], correlationId],
    );
    expect(requiredValue(lease[0]).generation_id).toBe(generationOne);

    await dataSource.query(
      `update public.knowledge_generations
          set state = 'superseded', superseded_at = now() where id = $1`,
      [generationOne],
    );
    await dataSource.query(
      `insert into public.knowledge_generations (id, knowledge_space_id, workspace_key, state, activated_at)
       values ($1::uuid, $2::uuid, $3::text, 'active', now())`,
      [generationTwo, isolationSpaceId, key()],
    );
    await dataSource.query(
      `update public.knowledge_space_generation_pointers
          set generation_id = $1::uuid where knowledge_space_id = $2::uuid`,
      [generationTwo, isolationSpaceId],
    );
    const active = await dataSource.query<Array<{ generation_id: string }>>(
      `select generation_id from public.knowledge_space_generation_pointers
        where knowledge_space_id = $1`,
      [isolationSpaceId],
    );
    expect(requiredValue(active[0]).generation_id).toBe(generationTwo);
    const pinned = await dataSource.query<Array<{ generation_id: string }>>(
      `select generation_id from public.knowledge_generation_read_leases where id = $1`,
      [requiredValue(lease[0]).lease_id],
    );
    expect(requiredValue(pinned[0]).generation_id).toBe(generationOne);
    await dataSource.query(`select public.release_knowledge_read_leases($1::uuid[])`, [
      [requiredValue(lease[0]).lease_id],
    ]);
  });
});

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}
