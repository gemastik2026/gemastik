import { Injectable } from "@nestjs/common";
import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource } from "typeorm";
import type { SkillCatalogEntry } from "./skill-runtime";
import type { PromptDescriptor } from "../contracts";

export type ActiveService = {
  skillId: string;
  revisionId: string;
  connectionId: string | null;
  name: string;
  institution: string;
  revision: number | null;
  digest: string | null;
  activationVersion: number;
};

export type PendingServiceOffer = {
  offerId: string;
  skillId: string;
  revisionId: string;
  connectionId: string | null;
  serviceName: string;
  connectionName: string | null;
  institution: string;
  summary: string;
  activationVersion: number;
  createdAt: string;
  expiresAt: string;
};

export type ServiceOfferHistory = {
  offerId: string;
  serviceId: string;
  serviceName: string;
  connectionName: string | null;
  institution: string;
  summary: string;
  switchingFrom: string | null;
  state: "pending" | "accepted" | "rejected" | "expired" | "superseded" | "unavailable";
  createdAt: string;
  expiresAt: string;
  decidedAt: string | null;
  activationFailed: boolean;
  afterOrdinal: number;
};

export type ServiceState = {
  active: ActiveService | null;
  pendingOffer: PendingServiceOffer | null;
  activationVersion: number;
};

export type ServicePlanStatus =
  "planned" | "offered" | "active" | "completed" | "skipped" | "unavailable";

export type ServicePlanItem = {
  skillId: string;
  position: number;
  serviceName: string;
  institution: string;
  status: ServicePlanStatus;
  draftOperationId: string | null;
  evidenceOperationId: string | null;
};

export type ServiceDecisionOutcome = "accepted" | "rejected" | "stale" | "expired" | "unavailable";

export type ServiceDecision = {
  outcome: ServiceDecisionOutcome;
  state: ServiceState;
};

type SessionRow = {
  active_skill_id: string | null;
  active_revision_id: string | null;
  active_connection_id: string | null;
  active_skill_name: string | null;
  active_institution_name: string | null;
  active_skill_revision: number | null;
  active_digest: string | null;
  activation_version: number;
};

type OfferRow = {
  id: string;
  skill_id: string;
  revision_id: string;
  connection_id: string | null;
  connection_name: string | null;
  service_name: string;
  institution_name: string;
  summary: string;
  activation_version: number;
  created_at: Date | string;
  expires_at: Date | string;
};

type OfferDecisionRow = {
  id: string;
  skill_id: string;
  revision_id: string;
  connection_id: string | null;
  connection_name: string | null;
  skill_revision: number | null;
  digest: string | null;
  service_name: string;
  institution_name: string;
  state: string;
  activation_version: number;
  expires_at: Date;
};

type OfferHistoryRow = {
  id: string;
  skill_id: string;
  connection_name: string | null;
  service_name: string;
  institution_name: string;
  summary: string;
  previous_service_name: string | null;
  state: ServiceOfferHistory["state"];
  created_at: Date | string;
  expires_at: Date | string;
  decided_at: Date | string | null;
  activation_failed: boolean;
  after_ordinal: number | null;
};

export type PendingOfferForDecision = {
  offerId: string;
  skillId: string;
  revisionId: string;
  connectionId: string | null;
  connectionName: string | null;
  skillRevision: number | null;
  digest: string | null;
  serviceName: string;
  institution: string;
  state: string;
  activationVersion: number;
  expiresAt: Date;
};

type DecisionRow = {
  outcome: ServiceDecisionOutcome;
  activation_version: number;
  skill_id: string | null;
  service_name: string | null;
  institution_name: string | null;
};

type PlanRow = {
  skill_id: string;
  position: number;
  service_name: string;
  institution_name: string;
  status: ServicePlanStatus;
  draft_operation_id: string | null;
  evidence_operation_id: string | null;
};

const OFFER_TTL_SECONDS = 15 * 60;

/**
 * Render the persisted plan for the model. Only public service identity and
 * step status are included; no citizen data or document content is stored in
 * a plan item.
 */
export function servicePlanSummary(items: ServicePlanItem[]): string {
  if (items.length === 0) return "";
  return [
    "## Rencana kebutuhan warga",
    "Urutan ini disepakati warga dan dapat diubah. Jangan menyatakan urutan sebagai kewajiban instansi.",
    ...items.map(
      (item) =>
        `${String(item.position + 1)}. ${item.serviceName} (${item.institution}) · ${item.status}`,
    ),
  ].join("\n");
}

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

export function serviceOfferPrompt(
  offer: PendingServiceOffer,
  active: ActiveService | null,
): Extract<PromptDescriptor, { kind: "service_offer" }> {
  return {
    kind: "service_offer",
    offerId: offer.offerId,
    serviceId: offer.skillId,
    serviceName: offer.serviceName,
    connectionName: offer.connectionName,
    institution: offer.institution,
    summary: offer.summary,
    switchingFrom: active?.name ?? null,
    createdAt: offer.createdAt,
    expiresAt: offer.expiresAt,
  };
}

@Injectable()
export class ServiceRegistryService {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  /**
   * The most recent service this conversation activated and that is no longer
   * active. Publication withdrawal and owner deactivation end the session
   * immediately, so this lets the next turn explain why the service vanished
   * instead of answering as if the citizen never chose one.
   */
  async lastEndedService(
    conversationId: string,
  ): Promise<{ name: string; institution: string } | null> {
    const rows = await this.dataSource.query<
      Array<{ service_name: string; institution_name: string }>
    >(
      `select o.service_name, o.institution_name
         from public.agent_service_offers o
         join public.agent_service_sessions s on s.conversation_id = o.conversation_id
        where o.conversation_id = $1
          and o.state = 'accepted'
          and s.active_skill_id is null
          and s.end_reason = 'revoked'
          and o.decided_at > now() - interval '30 minutes'
        order by o.decided_at desc
        limit 1`,
      [conversationId],
    );
    const row = rows.at(0);
    return row ? { name: row.service_name, institution: row.institution_name } : null;
  }

  async loadState(conversationId: string): Promise<ServiceState> {
    await this.dataSource
      .query(`select public.reconcile_agent_service_offers($1::uuid)`, [conversationId])
      .catch(() => []);
    const [sessions, offers] = await Promise.all([
      this.dataSource.query<SessionRow[]>(
        `select active_skill_id, active_revision_id, active_connection_id,
                active_skill_name, active_institution_name,
                active_skill_revision, active_digest, activation_version
           from public.agent_service_sessions
          where conversation_id = $1
          limit 1`,
        [conversationId],
      ),
      this.dataSource.query<OfferRow[]>(
        `select o.id, o.skill_id, o.revision_id, o.connection_id,
                o.connection_name, o.service_name,
                o.institution_name, o.summary, o.activation_version,
                o.created_at, o.expires_at
           from public.agent_service_offers o
           join public.agent_conversations ac on ac.id = o.conversation_id
           join public.mcp_connections c on c.id = o.connection_id
           join public.mcp_skills s
             on s.id = o.skill_id and s.connection_id = o.connection_id
           join public.mcp_skill_revisions sr
             on sr.skill_id = s.id and sr.revision = c.published_revision
           join public.institutions i on i.id = c.institution_id
          where o.conversation_id = $1
            and o.state = 'pending'
            and s.is_active
            and not s.admin_disabled
            and c.published_revision is not null
            and (o.skill_revision is null or sr.revision = o.skill_revision)
            and (o.digest is null or o.digest = '' or sr.digest = o.digest)
            and i.status = 'active'
            and (
              (ac.institution_id is not null and c.institution_id = ac.institution_id)
              or ac.institution_id is null
            )
            and not exists (
              select 1 from public.agent_turns t
               where t.id = o.turn_id and t.status <> 'completed'
            )
          limit 1`,
        [conversationId],
      ),
    ]);
    const session = sessions.at(0);
    const offer = offers.at(0);
    return {
      active:
        session?.active_skill_id && session.active_revision_id
          ? {
              skillId: session.active_skill_id,
              revisionId: session.active_revision_id,
              connectionId: session.active_connection_id,
              name: session.active_skill_name ?? "Layanan",
              institution: session.active_institution_name ?? "Instansi",
              revision: session.active_skill_revision,
              digest: session.active_digest,
              activationVersion: session.activation_version,
            }
          : null,
      pendingOffer: offer
        ? {
            offerId: offer.id,
            skillId: offer.skill_id,
            revisionId: offer.revision_id,
            connectionId: offer.connection_id,
            serviceName: offer.service_name,
            connectionName: offer.connection_name,
            institution: offer.institution_name,
            summary: offer.summary,
            activationVersion: offer.activation_version,
            createdAt: toIso(offer.created_at),
            expiresAt: toIso(offer.expires_at),
          }
        : null,
      activationVersion: session?.activation_version ?? 0,
    };
  }

  async loadOfferHistory(conversationId: string): Promise<ServiceOfferHistory[]> {
    const rows = await this.dataSource.query<OfferHistoryRow[]>(
      `select o.id, o.skill_id, o.connection_name, o.service_name,
              o.institution_name, o.summary, o.previous_service_name,
              o.state::text as state, o.created_at, o.expires_at, o.decided_at,
              o.activation_failed, o.after_ordinal
         from public.agent_service_offers o
        where o.conversation_id = $1
        order by o.after_ordinal nulls last, o.created_at, o.id`,
      [conversationId],
    );
    return rows.map((row) => ({
      offerId: row.id,
      serviceId: row.skill_id,
      serviceName: row.service_name,
      connectionName: row.connection_name,
      institution: row.institution_name,
      summary: row.summary,
      switchingFrom: row.previous_service_name,
      state: row.state,
      createdAt: toIso(row.created_at),
      expiresAt: toIso(row.expires_at),
      decidedAt: row.decided_at ? toIso(row.decided_at) : null,
      activationFailed: row.activation_failed,
      afterOrdinal: row.after_ordinal ?? -1,
    }));
  }

  /**
   * Record every public service presented to the citizen. A later offer and
   * activation must resolve back to one of these rows, so a model-invented ID
   * or a service never shown in this conversation cannot be activated.
   */
  async recordServedCandidates(conversationId: string, skillIds: string[]): Promise<void> {
    const unique = [...new Set(skillIds.filter(Boolean))];
    if (unique.length === 0) return;
    await this.dataSource.query(
      `insert into public.agent_service_candidates (
         conversation_id, skill_id, connection_id
       )
       select $1::uuid, s.id, s.connection_id
         from public.mcp_skills s
         join public.mcp_connections c on c.id = s.connection_id
         join public.mcp_skill_revisions sr
           on sr.skill_id = s.id and sr.revision = c.published_revision
         join public.institutions i on i.id = c.institution_id
        where s.id = any($2::uuid[])
          and s.is_active
          and not s.admin_disabled
          and c.published_revision is not null
          and i.status = 'active'
       on conflict (conversation_id, skill_id, connection_id) do update
         set last_served_at = now()`,
      [conversationId, unique],
    );
  }

  async wasServed(
    conversationId: string,
    skillId: string,
    connectionId?: string | null,
  ): Promise<boolean> {
    const rows = await this.dataSource.query<Array<{ served: boolean }>>(
      `select exists (
         select 1 from public.agent_service_candidates
          where conversation_id = $1
            and skill_id = $2
            and ($3::uuid is null or connection_id = $3)
       ) as served`,
      [conversationId, skillId, connectionId ?? null],
    );
    return rows.at(0)?.served === true;
  }

  async createOffer(input: {
    conversationId: string;
    turnId: string;
    entry: SkillCatalogEntry;
    activationVersion: number;
    switchingFrom: ActiveService | null;
  }): Promise<PendingServiceOffer> {
    if (
      !(await this.wasServed(input.conversationId, input.entry.skillId, input.entry.connectionId))
    ) {
      throw new Error("SERVICE_OFFER_NOT_SERVED");
    }
    const rows = await this.dataSource.query<OfferRow[]>(
      `select * from public.create_agent_service_offer(
         $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::integer, $6::text,
         $7::text, $8::text, $9::text, $10::integer, $11::integer, $12::uuid
       )`,
      [
        input.conversationId,
        input.entry.skillId,
        input.entry.revisionId,
        input.entry.connectionId,
        input.entry.revision,
        input.entry.digest,
        input.entry.name,
        input.entry.institutionName,
        input.entry.description,
        input.activationVersion,
        OFFER_TTL_SECONDS,
        input.turnId,
      ],
    );
    const offer = rows.at(0);
    if (!offer) throw new Error("SERVICE_OFFER_CREATE_FAILED");
    return {
      offerId: offer.id,
      skillId: offer.skill_id,
      revisionId: offer.revision_id,
      connectionId: offer.connection_id,
      serviceName: offer.service_name,
      connectionName: offer.connection_name ?? input.entry.connectionName,
      institution: offer.institution_name,
      summary: offer.summary,
      activationVersion: offer.activation_version,
      createdAt: toIso(offer.created_at),
      expiresAt: toIso(offer.expires_at),
    };
  }

  /**
   * Load a specific offer for the activation probe. The runtime still calls
   * the atomic decide/mark RPC afterwards, so a concurrent decision or expiry
   * remains authoritative.
   */
  async loadOfferForDecision(
    conversationId: string,
    offerId: string,
  ): Promise<PendingOfferForDecision | null> {
    const rows = await this.dataSource.query<OfferDecisionRow[]>(
      `select o.id, o.skill_id, o.revision_id, o.connection_id,
              o.connection_name, o.skill_revision, o.digest,
              o.service_name, o.institution_name, o.state::text as state,
              o.activation_version, o.expires_at
         from public.agent_service_offers o
        where o.id = $1 and o.conversation_id = $2
        limit 1`,
      [offerId, conversationId],
    );
    const row = rows.at(0);
    if (!row) return null;
    return {
      offerId: row.id,
      skillId: row.skill_id,
      revisionId: row.revision_id,
      connectionId: row.connection_id,
      connectionName: row.connection_name,
      skillRevision: row.skill_revision,
      digest: row.digest,
      serviceName: row.service_name,
      institution: row.institution_name,
      state: row.state,
      activationVersion: row.activation_version,
      expiresAt: row.expires_at,
    };
  }

  /**
   * Atomically close only the checked offer as unavailable. Rejections,
   * active-service changes, activation versions, and drafts are untouched.
   */
  async markOfferUnavailable(input: {
    conversationId: string;
    offerId: string;
    activationVersion: number;
  }): Promise<ServiceDecision> {
    const rows = await this.dataSource.query<DecisionRow[]>(
      `select * from public.close_agent_service_offer_unavailable($1::uuid, $2::uuid, $3::integer)`,
      [input.conversationId, input.offerId, input.activationVersion],
    );
    const row = rows.at(0);
    if (!row) {
      return { outcome: "stale", state: await this.loadState(input.conversationId) };
    }
    return {
      outcome: row.outcome,
      state: await this.loadState(input.conversationId),
    };
  }

  async decide(input: {
    conversationId: string;
    offerId: string;
    accepted: boolean;
  }): Promise<ServiceDecision> {
    let rows: DecisionRow[];
    try {
      rows = await this.dataSource.query<DecisionRow[]>(
        `select * from public.decide_agent_service_offer($1::uuid, $2::uuid, $3::boolean)`,
        [input.conversationId, input.offerId, input.accepted],
      );
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === "40001") {
        return { outcome: "stale", state: await this.loadState(input.conversationId) };
      }
      throw error;
    }
    const row = rows.at(0);
    if (!row) {
      return { outcome: "stale", state: await this.loadState(input.conversationId) };
    }
    return {
      outcome: row.outcome,
      state: await this.loadState(input.conversationId),
    };
  }

  async end(
    conversationId: string,
    reason: "voluntary" | "revoked" = "voluntary",
  ): Promise<number> {
    const rows = await this.dataSource.query<Array<{ end_agent_service_with_reason: number }>>(
      `select public.end_agent_service_with_reason($1::uuid, $2::text) as end_agent_service_with_reason`,
      [conversationId, reason],
    );
    return rows.at(0)?.end_agent_service_with_reason ?? 0;
  }

  async loadPlan(conversationId: string): Promise<ServicePlanItem[]> {
    const rows = await this.dataSource.query<PlanRow[]>(
      `select skill_id, position, service_name, institution_name, status,
              draft_operation_id, evidence_operation_id
         from public.agent_service_plan_items
        where conversation_id = $1
        order by position, created_at`,
      [conversationId],
    );
    return rows.map((row) => this.planItem(row));
  }

  async replacePlan(input: {
    conversationId: string;
    entries: Array<{ skillId: string; serviceName: string; institution: string }>;
  }): Promise<ServicePlanItem[]> {
    const items = input.entries.map((entry, position) => ({
      skillId: entry.skillId,
      position,
      serviceName: entry.serviceName,
      institutionName: entry.institution,
    }));
    const rows = await this.dataSource.query<PlanRow[]>(
      `select skill_id, position, service_name, institution_name, status,
              draft_operation_id, evidence_operation_id
         from public.replace_agent_service_plan($1::uuid, $2::jsonb)`,
      [input.conversationId, JSON.stringify(items)],
    );
    return rows.map((row) => this.planItem(row));
  }

  async setPlanStatus(input: {
    conversationId: string;
    skillId: string;
    status: ServicePlanStatus;
    operationId?: string | null;
    operationKind?: "draft" | "evidence" | null;
  }): Promise<void> {
    await this.dataSource.query(
      `select public.set_agent_service_plan_status(
         $1::uuid, $2::uuid, $3::text, $4::uuid, $5::text
       )`,
      [
        input.conversationId,
        input.skillId,
        input.status,
        input.operationId ?? null,
        input.operationKind ?? null,
      ],
    );
  }

  private planItem(row: PlanRow): ServicePlanItem {
    return {
      skillId: row.skill_id,
      position: row.position,
      serviceName: row.service_name,
      institution: row.institution_name,
      status: row.status,
      draftOperationId: row.draft_operation_id,
      evidenceOperationId: row.evidence_operation_id,
    };
  }
}
