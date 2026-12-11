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
  institution: string;
  summary: string;
  activationVersion: number;
  expiresAt: string;
};

export type ServiceState = {
  active: ActiveService | null;
  pendingOffer: PendingServiceOffer | null;
  activationVersion: number;
};

export type ServiceDecisionOutcome =
  | "accepted"
  | "rejected"
  | "stale"
  | "expired"
  | "unavailable";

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
  service_name: string;
  institution_name: string;
  summary: string;
  activation_version: number;
  expires_at: Date;
};

type DecisionRow = {
  outcome: ServiceDecisionOutcome;
  activation_version: number;
  skill_id: string | null;
  service_name: string | null;
  institution_name: string | null;
};

const OFFER_TTL_SECONDS = 15 * 60;

export function serviceOfferPrompt(
  offer: PendingServiceOffer,
  active: ActiveService | null,
): Extract<PromptDescriptor, { kind: "service_offer" }> {
  return {
    kind: "service_offer",
    offerId: offer.offerId,
    serviceId: offer.skillId,
    serviceName: offer.serviceName,
    institution: offer.institution,
    summary: offer.summary,
    switchingFrom: active?.name ?? null,
    expiresAt: offer.expiresAt,
  };
}

@Injectable()
export class ServiceRegistryService {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  async loadState(conversationId: string): Promise<ServiceState> {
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
        `select id, skill_id, revision_id, connection_id, service_name,
                institution_name, summary, activation_version, expires_at
           from public.agent_service_offers
          where conversation_id = $1 and state = 'pending'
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
            institution: offer.institution_name,
            summary: offer.summary,
            activationVersion: offer.activation_version,
            expiresAt: offer.expires_at.toISOString(),
          }
        : null,
      activationVersion: session?.activation_version ?? 0,
    };
  }

  async createOffer(input: {
    conversationId: string;
    entry: SkillCatalogEntry;
    activationVersion: number;
    switchingFrom: ActiveService | null;
  }): Promise<PendingServiceOffer> {
    const rows = await this.dataSource.query<OfferRow[]>(
      `select * from public.create_agent_service_offer(
         $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::integer, $6::text,
         $7::text, $8::text, $9::text, $10::integer, $11::integer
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
      institution: offer.institution_name,
      summary: offer.summary,
      activationVersion: offer.activation_version,
      expiresAt: offer.expires_at.toISOString(),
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

  async end(conversationId: string): Promise<number> {
    const rows = await this.dataSource.query<Array<{ end_agent_service: number }>>(
      `select public.end_agent_service($1::uuid) as end_agent_service`,
      [conversationId],
    );
    return rows.at(0)?.end_agent_service ?? 0;
  }
}
