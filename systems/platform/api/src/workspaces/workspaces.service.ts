import { Injectable } from "@nestjs/common";
import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource } from "typeorm";
import type { Membership, UserActor } from "../common/actor";
import { AppError } from "../common/errors";

@Injectable()
export class WorkspacesService {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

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
    const [agent] = await this.dataSource.query<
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
    const [counts] = await this.dataSource.query<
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
    return this.dataSource.query(
      `select id, name, slug::text as slug, status::text as status,
              created_by, deactivated_at, logo_path, created_at, updated_at
         from public.institutions
        order by name`,
    );
  }

  async createInstitution(input: {
    actorId: string;
    name: string;
    slug: string;
  }) {
    const rows = await this.dataSource.query<
      Array<{ id: string; name: string; slug: string; status: string; logo_path: string | null }>
    >(
      `insert into public.institutions (name, slug, created_by)
       values ($1, $2, $3)
       returning id, name, slug::text as slug, status::text as status, logo_path`,
      [input.name.trim(), input.slug.trim(), input.actorId],
    );
    const institution = rows[0];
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
    const institution = rows[0];
    if (!institution) throw new AppError(404, "INSTITUTION_NOT_FOUND");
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

  async institutionDetail(institutionId: string) {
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
    const institution = institutions[0];
    if (!institution) return null;
    const [invitations, members] = await Promise.all([
      this.dataSource.query(
        `select id, email::text as email, status::text as status, expires_at
           from public.invitations where institution_id = $1
          order by created_at desc limit 100`,
        [institutionId],
      ),
      this.listMembers(institutionId),
    ]);
    return { institution, invitations, members };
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
    if (!rows[0]) throw new AppError(404, "INSTITUTION_NOT_FOUND");
    await this.appendAudit({
      actorId: input.actorId,
      institutionId: input.institutionId,
      action: "institution.logo_changed",
      objectType: "institution",
      objectId: input.institutionId,
      result: "success",
      metadata: { path: input.path },
    });
    return rows[0];
  }

  async institutionLogoPath(institutionId: string) {
    const rows = await this.dataSource.query<Array<{ logo_path: string | null; slug: string }>>(
      `select logo_path, slug::text as slug from public.institutions where id = $1 limit 1`,
      [institutionId],
    );
    return rows[0] ?? null;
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

  async dashboard() {
    const [counts] = await this.dataSource.query<Array<Record<string, string>>>(
      `select
         (select count(*) from public.institutions) as institutions_total,
         (select count(*) from public.institutions where status = 'active') as institutions_active,
         (select count(*) from public.skills where archived_at is null) as skills_total,
         (select count(*) from public.skills where archived_at is null and publication_status = 'published') as skills_published,
         (select count(*) from public.knowledge_sources where is_active) as knowledge_total,
         (select count(*) from public.knowledge_sources where is_active and serving_state = 'serving') as knowledge_serving,
         (select count(*) from public.mcp_connections) as mcp_total,
         (select count(*) from public.mcp_connections where status = 'healthy') as mcp_healthy,
         (select count(*) from public.mcp_connections where status = 'unknown') as mcp_unknown`,
    );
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
        limit 8`,
    );
    return {
      institutions: {
        total: Number(counts?.institutions_total ?? 0),
        active: Number(counts?.institutions_active ?? 0),
      },
      skills: {
        total: Number(counts?.skills_total ?? 0),
        published: Number(counts?.skills_published ?? 0),
      },
      knowledge: {
        total: Number(counts?.knowledge_total ?? 0),
        serving: Number(counts?.knowledge_serving ?? 0),
      },
      mcp: {
        total: Number(counts?.mcp_total ?? 0),
        healthy: Number(counts?.mcp_healthy ?? 0),
        unknown: Number(counts?.mcp_unknown ?? 0),
      },
      activity: activity.map((event) => ({
        id: event.id,
        action: event.action,
        objectType: event.object_type,
        result: event.result,
        createdAt: event.created_at,
        ownerLabel: event.institution_id === null
          ? "Platform"
          : event.institution_name ?? "Instansi tidak tersedia",
      })),
      generatedAt: new Date().toISOString(),
    };
  }

  async listMembers(institutionId: string) {
    return this.dataSource.query(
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
        order by p.email`,
      [institutionId],
    );
  }

  async listInvitations(institutionId: string) {
    return this.dataSource.query(
      `select id,
              email::text as email,
              status::text as status,
              delivery_status::text as delivery_status,
              expires_at,
              created_at
         from public.invitations
        where institution_id = $1
        order by created_at desc
        limit 100`,
      [institutionId],
    );
  }

  async revokeInvitation(institutionId: string, invitationId: string) {
    const rows = await this.dataSource.query<Array<{ id: string }>>(
      `update public.invitations
          set status = 'revoked', token_hash = null, updated_at = now()
        where id = $1 and institution_id = $2 and status = 'pending'
        returning id`,
      [invitationId, institutionId],
    );
    if (!rows[0]) throw new AppError(404, "INVITATION_NOT_FOUND");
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
    if (!rows[0]) throw new AppError(404, "MEMBER_NOT_FOUND");
  }

  async audit(institutionId: string, limit: number) {
    return this.dataSource.query(
      `select e.id, e.action, e.actor_id,
              p.display_name as actor_name, p.email::text as actor_email,
              e.object_type, e.object_id, e.metadata, e.created_at,
              e.result
         from public.audit_events e
         left join public.profiles p on p.id = e.actor_id
        where e.institution_id = $1
        order by e.created_at desc, e.id desc
        limit $2`,
      [institutionId, limit],
    );
  }

  async platformAudit(limit: number) {
    return this.dataSource.query(
      `select e.id, e.institution_id, e.action, e.actor_id,
              p.display_name as actor_name, p.email::text as actor_email,
              e.object_type, e.object_id, e.metadata, e.created_at,
              e.result,
              i.name as institution_name
         from public.audit_events e
         left join public.profiles p on p.id = e.actor_id
         left join public.institutions i on i.id = e.institution_id
        order by e.created_at desc, e.id desc
        limit $1`,
      [limit],
    );
  }
}
