import { Injectable } from "@nestjs/common";
import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource } from "typeorm";
import { AuthService } from "../auth/auth.service";
import type { Membership, UserActor } from "../common/actor";
import { AppError, isUniqueViolation } from "../common/errors";
import {
  effectivePage,
  numberedPage,
  numberedPageOffset,
  parsePageWindow,
} from "../common/pagination";
import { isArray, isRecord, nullableTextOf, recordOf, textOf } from "../common/value";

export type AuditQuery = {
  limit?: number | undefined;
  numbered?: boolean | undefined;
  page?: number | undefined;
  pageSize?: number | undefined;
  actor?: string | undefined;
  action?: string | undefined;
  object?: string | undefined;
  result?: string | undefined;
  start?: string | undefined;
  end?: string | undefined;
  owner?: string | undefined;
};

type InstitutionRow = {
  id: string;
  name: string;
  slug: string;
  status: string;
  created_by: string | null;
  deactivated_at: string | null;
  logo_path: string | null;
  created_at: string;
  updated_at: string;
};

type MemberRow = {
  id: string;
  user_id: string;
  role: string;
  status: string;
  created_at: string;
  email: string;
  display_name: string | null;
};

type AuditEventRow = {
  id: number;
  institution_id: string | null;
  action: string;
  actor_id: string | null;
  actor_name: string | null;
  actor_email: string | null;
  object_type: string;
  object_id: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
  result: string;
  institution_name: string | null;
};

@Injectable()
export class WorkspacesService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly auth: AuthService,
  ) {}

  async overview(input: { user: UserActor; membership: Membership }) {
    const institutionId = input.membership.institutionId;
    const [institution] = await this.dataSource.query<
      Array<{
        id: string;
        name: string;
        slug: string;
        status: string;
        created_at: string;
      }>
    >(
      `select id, name, slug::text as slug, status::text as status, created_at
         from public.institutions where id = $1`,
      [institutionId],
    );
    const agentRows = await this.dataSource.query<
      Array<{
        id: string;
        name: string;
        description: string;
        lock_version: number;
        updated_at: string;
      }>
    >(
      `select id, name, description, lock_version, updated_at
         from public.agents
        where id = '00000000-0000-4000-8000-000000000001'::uuid
           or institution_id = $1
        order by (institution_id is null), created_at
        limit 1`,
      [institutionId],
    );
    const agent = agentRows.at(0);
    const countsRows = await this.dataSource.query<
      Array<{
        knowledge_sources: string;
        scrape_jobs: string;
        skills: string;
        members: string;
      }>
    >(
      `with space as (
         select id from public.knowledge_spaces
          where owner_scope = 'institution' and institution_id = $1
          limit 1
       )
       select
         (select count(*) from public.knowledge_sources where knowledge_space_id = (select id from space)) as knowledge_sources,
         (select count(*) from public.web_scrape_jobs where knowledge_space_id = (select id from space)) as scrape_jobs,
         (select count(*) from public.skills where institution_id = $1 and archived_at is null) as skills,
         (select count(*) from public.institution_members where institution_id = $1 and status = 'active') as members`,
      [institutionId],
    );
    const counts = countsRows.at(0);
    return {
      user: {
        id: input.user.userId,
        email: input.user.email,
        displayName: input.user.displayName,
      },
      membership: input.membership,
      institution,
      agent: agent ?? null,
      counts: {
        knowledgeSources: Number(counts?.knowledge_sources ?? 0),
        scrapeJobs: Number(counts?.scrape_jobs ?? 0),
        skills: Number(counts?.skills ?? 0),
        members: Number(counts?.members ?? 0),
      },
    };
  }

  async listInstitutions() {
    return this.dataSource.query<InstitutionRow[]>(
      `select id, name, slug::text as slug, status::text as status,
              created_by, deactivated_at, logo_path, created_at, updated_at
         from public.institutions
        order by name, id`,
    );
  }

  async listInstitutionsPage(input: {
    page: number;
    pageSize: number;
    search?: string | undefined;
    status?: string | undefined;
  }) {
    const clauses: string[] = [];
    const params: unknown[] = [];
    const push = (value: unknown) => {
      params.push(value);
      return `$${String(params.length)}`;
    };
    if (input.search) {
      const search = push(`%${input.search.replace(/[\\%_]/g, "\\$&")}%`);
      clauses.push(`(name ilike ${search} or slug::text ilike ${search})`);
    }
    if (input.status === "active" || input.status === "inactive") {
      clauses.push(`status = ${push(input.status)}`);
    }
    const where = clauses.length ? `where ${clauses.join(" and ")}` : "";
    const totalRow = (
      await this.dataSource.query<Array<{ count: string }>>(
        `select count(*)::text as count from public.institutions ${where}`,
        params,
      )
    ).at(0);
    const totalItems = Number.parseInt(totalRow?.count ?? "0", 10);
    const page = effectivePage(input.page, totalItems, input.pageSize);
    const rows = await this.dataSource.query<InstitutionRow[]>(
      `select id, name, slug::text as slug, status::text as status,
              created_by, deactivated_at, logo_path, created_at, updated_at
         from public.institutions
        ${where}
        order by name, id
        limit ${push(input.pageSize)} offset ${push(numberedPageOffset(page, input.pageSize))}`,
      params,
    );
    return {
      ...numberedPage({
        items: rows,
        page,
        pageSize: input.pageSize,
        totalItems,
      }),
      institutions: rows,
    };
  }

  async createInstitution(input: { actorId: string; name: string; slug: string }) {
    const rows = await this.dataSource.query<
      Array<{ id: string; name: string; slug: string; status: string; logo_path: string | null }>
    >(
      `insert into public.institutions (name, slug, created_by)
       values ($1, $2, $3)
       returning id, name, slug::text as slug, status::text as status, logo_path`,
      [input.name.trim(), input.slug.trim(), input.actorId],
    );
    const institution = rows.at(0);
    if (!institution) throw new AppError(500, "INSTITUTION_CREATE_FAILED");
    await this.appendAudit({
      actorId: input.actorId,
      institutionId: institution.id,
      action: "institution.created",
      objectType: "institution",
      objectId: institution.id,
      result: "success",
      metadata: { slug: institution.slug },
    });
    return institution;
  }

  async setInstitutionStatus(input: {
    actorId: string;
    institutionId: string;
    status: "active" | "inactive";
  }) {
    const rows = await this.dataSource.query<
      Array<{ id: string; name: string; slug: string; status: string; logo_path: string | null }>
    >(
      `update public.institutions
          set status = $2::public.institution_status,
              deactivated_at = case when $2 = 'inactive' then now() else null end,
              updated_at = now()
        where id = $1
        returning id, name, slug::text as slug, status::text as status, logo_path`,
      [input.institutionId, input.status],
    );
    const institutionRow = firstReturnedRow(rows);
    if (!institutionRow) throw new AppError(404, "INSTITUTION_NOT_FOUND");
    const institution = {
      id: textOf(institutionRow["id"]),
      name: textOf(institutionRow["name"]),
      slug: textOf(institutionRow["slug"]),
      status: textOf(institutionRow["status"]),
      logo_path: nullableTextOf(institutionRow["logo_path"]),
    };
    await this.appendAudit({
      actorId: input.actorId,
      institutionId: institution.id,
      action: "institution.status_changed",
      objectType: "institution",
      objectId: institution.id,
      result: "success",
      metadata: { status: input.status },
    });
    return institution;
  }

  async institutionDetail(institutionId: string, membersPage?: { page: number; pageSize: number }) {
    const institutions = await this.dataSource.query<
      Array<{
        id: string;
        name: string;
        slug: string;
        status: string;
        created_by: string | null;
        deactivated_at: string | null;
        logo_path: string | null;
      }>
    >(
      `select id, name, slug::text as slug, status::text as status,
              created_by, deactivated_at, logo_path
         from public.institutions where id = $1 limit 1`,
      [institutionId],
    );
    const institution = institutions.at(0);
    if (!institution) return null;
    if (!membersPage) {
      return { institution, members: await this.listMembers(institutionId) };
    }
    const members = await this.listMembersPage(institutionId, membersPage);
    return { institution, members: members.items, membersPage: members };
  }

  async setInstitutionLogo(input: {
    actorId: string;
    institutionId: string;
    path: string;
    previousPath: string | null;
  }) {
    const rows = await this.dataSource.query<Array<{ id: string; slug: string }>>(
      `update public.institutions
          set logo_path = $2, updated_at = now()
        where id = $1
        returning id, slug::text as slug`,
      [input.institutionId, input.path],
    );
    const updatedRow = firstReturnedRow(rows);
    if (!updatedRow) throw new AppError(404, "INSTITUTION_NOT_FOUND");
    const updated = { id: textOf(updatedRow["id"]), slug: textOf(updatedRow["slug"]) };
    await this.appendAudit({
      actorId: input.actorId,
      institutionId: input.institutionId,
      action: "institution.logo_changed",
      objectType: "institution",
      objectId: input.institutionId,
      result: "success",
      metadata: { path: input.path },
    });
    return updated;
  }

  async institutionLogoPath(institutionId: string) {
    const rows = await this.dataSource.query<Array<{ logo_path: string | null; slug: string }>>(
      `select logo_path, slug::text as slug from public.institutions where id = $1 limit 1`,
      [institutionId],
    );
    return rows.at(0) ?? null;
  }

  private async appendAudit(input: {
    actorId: string;
    institutionId: string | null;
    action: string;
    objectType: string;
    objectId: string;
    result: string;
    metadata: Record<string, unknown>;
  }) {
    await this.dataSource.query(
      `insert into public.audit_events
         (institution_id, actor_id, action, object_type, object_id, result, metadata)
       values ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
      [
        input.institutionId,
        input.actorId,
        input.action,
        input.objectType,
        input.objectId,
        input.result,
        JSON.stringify(input.metadata),
      ],
    );
  }

  async dashboard(input: { page?: number | undefined; pageSize?: number | undefined } = {}) {
    const window = parsePageWindow(
      {
        page: input.page === undefined ? undefined : String(input.page),
        pageSize: input.pageSize === undefined ? undefined : String(input.pageSize),
      },
      { pageSize: 8, maxPageSize: 100 },
    );
    const countsRows = await this.dataSource.query<Array<Record<string, string>>>(
      `select
         (select count(*) from public.institutions) as institutions_total,
         (select count(*) from public.institutions where status = 'active') as institutions_active,
         (select count(*) from public.skills where archived_at is null) as skills_total,
         (select count(*) from public.skills where archived_at is null and publication_status = 'published') as skills_published,
         (select count(*) from public.knowledge_sources where is_active) as knowledge_total,
         (select count(*) from public.knowledge_sources where is_active and serving_state = 'serving') as knowledge_serving,
         (select count(*) from public.mcp_connections) as mcp_total,
         (select count(*) from public.mcp_connections where status = 'healthy') as mcp_healthy,
         (select count(*) from public.mcp_connections where status = 'unknown') as mcp_unknown,
         (select count(*) from public.audit_events) as activity_total`,
    );
    const counts = countsRows.at(0);
    const totalItems = Number(counts?.["activity_total"] ?? 0);
    const page = effectivePage(window.page, totalItems, window.pageSize);
    const offset = numberedPageOffset(page, window.pageSize);
    const activity = await this.dataSource.query<
      Array<{
        id: number;
        institution_id: string | null;
        action: string;
        object_type: string;
        result: string;
        created_at: string;
        institution_name: string | null;
      }>
    >(
      `select e.id, e.institution_id, e.action, e.object_type, e.result, e.created_at,
              i.name as institution_name
         from public.audit_events e
         left join public.institutions i on i.id = e.institution_id
        order by e.created_at desc, e.id desc
        limit $1 offset $2`,
      [window.pageSize, offset],
    );
    const activityItems = activity.map((event) => ({
      id: event.id,
      action: event.action,
      objectType: event.object_type,
      result: event.result,
      createdAt: event.created_at,
      ownerLabel:
        event.institution_id === null
          ? "Platform"
          : (event.institution_name ?? "Instansi tidak tersedia"),
    }));
    return {
      institutions: {
        total: Number(counts?.["institutions_total"] ?? 0),
        active: Number(counts?.["institutions_active"] ?? 0),
      },
      skills: {
        total: Number(counts?.["skills_total"] ?? 0),
        published: Number(counts?.["skills_published"] ?? 0),
      },
      knowledge: {
        total: Number(counts?.["knowledge_total"] ?? 0),
        serving: Number(counts?.["knowledge_serving"] ?? 0),
      },
      mcp: {
        total: Number(counts?.["mcp_total"] ?? 0),
        healthy: Number(counts?.["mcp_healthy"] ?? 0),
        unknown: Number(counts?.["mcp_unknown"] ?? 0),
      },
      activity: activityItems,
      activityPage: numberedPage({
        items: activityItems,
        page,
        pageSize: window.pageSize,
        totalItems,
      }),
      items: activityItems,
      page,
      pageSize: window.pageSize,
      totalItems,
      totalPages: numberedPage({
        items: activityItems,
        page,
        pageSize: window.pageSize,
        totalItems,
      }).totalPages,
      generatedAt: new Date().toISOString(),
    };
  }

  async listMembers(institutionId: string) {
    return this.dataSource.query<MemberRow[]>(
      `select m.id,
              m.user_id,
              m.role,
              m.status::text as status,
              m.created_at,
              p.email::text as email,
              p.display_name
         from public.institution_members m
         join public.profiles p on p.id = m.user_id
        where m.institution_id = $1
        order by p.email, m.id`,
      [institutionId],
    );
  }

  async listMembersPage(institutionId: string, input: { page: number; pageSize: number }) {
    const totalRow = (
      await this.dataSource.query<Array<{ count: string }>>(
        `select count(*)::text as count
         from public.institution_members m
        where m.institution_id = $1`,
        [institutionId],
      )
    ).at(0);
    const totalItems = Number.parseInt(totalRow?.count ?? "0", 10);
    const page = effectivePage(input.page, totalItems, input.pageSize);
    const items = await this.dataSource.query<MemberRow[]>(
      `select m.id,
              m.user_id,
              m.role,
              m.status::text as status,
              m.created_at,
              p.email::text as email,
              p.display_name
         from public.institution_members m
         join public.profiles p on p.id = m.user_id
        where m.institution_id = $1
        order by p.email, m.id
        limit $2 offset $3`,
      [institutionId, input.pageSize, numberedPageOffset(page, input.pageSize)],
    );
    return numberedPage({
      items,
      page,
      pageSize: input.pageSize,
      totalItems,
    });
  }

  async createInstitutionAdmin(input: {
    institutionId: string;
    displayName: string;
    email: string;
    password: string;
  }) {
    const displayName = input.displayName.trim();
    if (!displayName || displayName.length > 160) {
      throw new AppError(400, "INVALID_DISPLAY_NAME");
    }
    const email = input.email.trim().toLowerCase();
    if (!zUuid(input.institutionId)) {
      throw new AppError(404, "INSTITUTION_NOT_FOUND");
    }

    try {
      return await this.dataSource.transaction(async (manager) => {
        const institutions = await manager.query<
          Array<{ id: string; name: string; status: "active" | "inactive" }>
        >(
          `select id, name, status::text as status
             from public.institutions
            where id = $1
            for update`,
          [input.institutionId],
        );
        const institution = institutions.at(0);
        if (!institution) throw new AppError(404, "INSTITUTION_NOT_FOUND");
        if (institution.status !== "active") {
          throw new AppError(409, "INSTITUTION_INACTIVE");
        }

        const userId = await this.auth.createAccountInTransaction(manager, {
          email,
          password: input.password,
          displayName,
        });

        const members = await manager.query<
          Array<{
            id: string;
            user_id: string;
            role: string;
            status: string;
            created_at: string;
          }>
        >(
          `insert into public.institution_members
             (institution_id, user_id, role, status)
           values ($1, $2, 'institution_admin', 'active')
           returning id, user_id, role, status::text as status, created_at`,
          [input.institutionId, userId],
        );
        const member = members.at(0);
        if (!member) throw new AppError(500, "MEMBER_CREATE_FAILED");

        return {
          id: member.id,
          userId: member.user_id,
          email,
          displayName,
          role: member.role,
          status: membershipStatus(member.status),
          createdAt: member.created_at,
        };
      });
    } catch (error) {
      if (error instanceof AppError) throw error;

      if (isUniqueViolation(error)) throw new AppError(409, "ACCOUNT_EXISTS");
      throw error;
    }
  }

  async updateMemberStatus(input: {
    institutionId: string;
    memberId: string;
    status: "active" | "inactive";
  }) {
    const rows = await this.dataSource.query<Array<{ id: string }>>(
      `update public.institution_members
          set status = $3::public.membership_status, updated_at = now()
        where id = $1 and institution_id = $2
        returning id`,
      [input.memberId, input.institutionId, input.status],
    );
    if (!firstReturnedRow(rows)) {
      throw new AppError(404, "MEMBER_NOT_FOUND");
    }
  }

  private auditWhere(input: AuditQuery, institutionId: string | null) {
    const clauses: string[] = [];
    const params: unknown[] = [];
    const push = (value: unknown) => {
      params.push(value);
      return `$${String(params.length)}`;
    };
    if (institutionId !== null) {
      clauses.push(`e.institution_id = ${push(institutionId)}`);
    } else if (input.owner === "platform") {
      clauses.push("e.institution_id is null");
    } else if (input.owner && zUuid(input.owner)) {
      clauses.push(`e.institution_id = ${push(input.owner)}`);
    }
    if (input.actor) clauses.push(`e.actor_id = ${push(input.actor)}`);
    if (input.action) clauses.push(`e.action = ${push(input.action)}`);
    if (input.object) clauses.push(`e.object_type = ${push(input.object)}`);
    if (input.result) clauses.push(`e.result = ${push(input.result)}`);
    if (input.start) clauses.push(`e.created_at >= ${push(input.start)}::timestamptz`);
    if (input.end) clauses.push(`e.created_at <= ${push(input.end)}::timestamptz`);
    return {
      sql: clauses.length ? `where ${clauses.join(" and ")}` : "",
      params,
    };
  }

  private async auditPage(institutionId: string | null, input: AuditQuery) {
    const filter = this.auditWhere(input, institutionId);
    const pageSize = Math.min(Math.max(input.pageSize ?? 50, 1), 200);
    const totalRow = (
      await this.dataSource.query<Array<{ count: string }>>(
        `select count(*)::text as count
         from public.audit_events e
        ${filter.sql}`,
        filter.params,
      )
    ).at(0);
    const totalItems = Number.parseInt(totalRow?.count ?? "0", 10);
    if (!input.numbered) {
      const events = await this.dataSource.query<AuditEventRow[]>(
        `select e.id, e.institution_id, e.action, e.actor_id,
                p.display_name as actor_name, p.email::text as actor_email,
                e.object_type, e.object_id, e.metadata, e.created_at,
                e.result,
                i.name as institution_name
           from public.audit_events e
           left join public.profiles p on p.id = e.actor_id
           left join public.institutions i on i.id = e.institution_id
          ${filter.sql}
          order by e.created_at desc, e.id desc
          limit $${String(filter.params.length + 1)}`,
        [...filter.params, Math.min(Math.max(input.limit ?? 50, 1), 200)],
      );
      return { events };
    }

    const page = effectivePage(input.page ?? 1, totalItems, pageSize);
    const events = await this.dataSource.query<AuditEventRow[]>(
      `select e.id, e.institution_id, e.action, e.actor_id,
              p.display_name as actor_name, p.email::text as actor_email,
              e.object_type, e.object_id, e.metadata, e.created_at,
              e.result,
              i.name as institution_name
         from public.audit_events e
         left join public.profiles p on p.id = e.actor_id
         left join public.institutions i on i.id = e.institution_id
        ${filter.sql}
        order by e.created_at desc, e.id desc
        limit $${String(filter.params.length + 1)} offset $${String(filter.params.length + 2)}`,
      [...filter.params, pageSize, numberedPageOffset(page, pageSize)],
    );
    return {
      events,
      ...numberedPage({ items: events, page, pageSize, totalItems }),
    };
  }

  async audit(institutionId: string, input: number | AuditQuery) {
    return this.auditPage(
      institutionId,
      typeof input === "number"
        ? { limit: input, numbered: false, page: 1, pageSize: input }
        : input,
    );
  }

  async platformAudit(input: number | AuditQuery) {
    return this.auditPage(
      null,
      typeof input === "number"
        ? { limit: input, numbered: false, page: 1, pageSize: input }
        : input,
    );
  }
}

function membershipStatus(value: string): "active" | "inactive" {
  if (value === "active" || value === "inactive") return value;
  throw new AppError(500, "MEMBER_STATUS_INVALID");
}

function firstReturnedRow(result: unknown): Record<string, unknown> | undefined {
  if (!isArray(result)) return undefined;
  const first = result[0];
  const row: unknown = isArray(first) ? first[0] : first;
  return isRecord(row) ? recordOf(row) : undefined;
}

function zUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}
