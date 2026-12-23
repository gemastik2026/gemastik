import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { MigrationInterface, QueryRunner } from "typeorm";

function readSql(name: string): string {
  return readFileSync(join(__dirname, "..", "sql", name), "utf8");
}

class Baseline1700000000001 implements MigrationInterface {
  name = "Baseline1700000000001";

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(readSql("0001-baseline.sql"));
  }

  down(): Promise<void> {
    return Promise.reject(new Error("The GovAgent baseline is not reversible."));
  }
}

class LocalIdentity1700000000002 implements MigrationInterface {
  name = "LocalIdentity1700000000002";

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(readSql("0002-local-identity.sql"));
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      drop table if exists public.storage_access_events;
      drop table if exists public.storage_upload_intents;
      drop table if exists public.platform_bootstrap_state;
      alter table public.invitations drop column if exists token_hash;
      drop table if exists auth.citizen_sessions;
      drop table if exists auth.password_reset_tokens;
      drop table if exists auth.sessions;
      alter table auth.users
        drop column if exists password_hash,
        drop column if exists email_confirmed_at,
        drop column if exists disabled_at,
        drop column if exists last_sign_in_at;
    `);
  }
}

class RemoveSkillCreator1700000000003 implements MigrationInterface {
  name = "RemoveSkillCreator1700000000003";

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(readSql("0003-remove-skill-creator.sql"));
  }

  down(): Promise<void> {
    return Promise.reject(new Error("Removing the Skill Creator workflow is not reversible."));
  }
}

class RemoveInvitationsAndEmail1700000000004 implements MigrationInterface {
  name = "RemoveInvitationsAndEmail1700000000004";

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(readSql("0004-remove-invitations-and-email.sql"));
  }

  down(): Promise<void> {
    return Promise.reject(new Error("Removing invitations and email delivery is not reversible."));
  }
}

class KnowledgePublicationClaim1700000000005 implements MigrationInterface {
  name = "KnowledgePublicationClaim1700000000005";

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(readSql("0005-knowledge-publication-claim.sql"));
  }

  down(): Promise<void> {
    return Promise.reject(new Error("The publication claim repair is not reversible."));
  }
}

class WebScrapeMarkdownDraft1700000000006 implements MigrationInterface {
  name = "WebScrapeMarkdownDraft1700000000006";

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(readSql("0006-web-scrape-markdown-draft.sql"));
  }

  down(): Promise<void> {
    return Promise.reject(new Error("The scrape Markdown draft migration is not reversible."));
  }
}

class SkillLifecycleUpdatedBy1700000000007 implements MigrationInterface {
  name = "SkillLifecycleUpdatedBy1700000000007";

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(readSql("0007-skill-lifecycle-updated-by.sql"));
  }

  down(): Promise<void> {
    return Promise.reject(new Error("The Skill lifecycle repair is not reversible."));
  }
}

class KnowledgeGenerationsAndAgentOperations1700000000008 implements MigrationInterface {
  name = "KnowledgeGenerationsAndAgentOperations1700000000008";

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(readSql("0008-knowledge-generations-and-agent-operations.sql"));
  }

  down(): Promise<void> {
    return Promise.reject(new Error("Knowledge generations are not reversible."));
  }
}

class McpInstitutionIntegration1700000000009 implements MigrationInterface {
  name = "McpInstitutionIntegration1700000000009";

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(readSql("0009-mcp-institution-integration.sql"));
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      drop function if exists public.set_mcp_skill_active(uuid, uuid, uuid, boolean);
      drop function if exists public.replace_mcp_discovery_v2(uuid, uuid, jsonb, jsonb, text, jsonb, jsonb);
      drop index if exists public.agent_operations_expiry_idx;
      alter table public.agent_operations
        drop constraint if exists agent_operations_operation_class_check,
        drop constraint if exists agent_operations_review_metadata_check,
        drop constraint if exists agent_operations_request_state_check,
        drop column if exists connection_id,
        drop column if exists operation_class,
        drop column if exists review_metadata,
        drop column if exists request_state,
        drop column if exists expires_at,
        drop column if exists institution_name,
        drop column if exists service_name;
      drop table if exists public.mcp_skills;
      drop index if exists public.mcp_tools_operation_class_idx;
      alter table public.mcp_tools
        drop constraint if exists mcp_tools_operation_class_check,
        drop column if exists operation_class;
      alter table public.mcp_connections
        drop constraint if exists mcp_connections_server_capabilities_check,
        drop constraint if exists mcp_connections_skills_revision_check,
        drop column if exists protocol_revision,
        drop column if exists server_capabilities,
        drop column if exists skills_revision;
    `);
  }
}

class ServiceSkillRegistry1700000000010 implements MigrationInterface {
  name = "ServiceSkillRegistry1700000000010";

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(readSql("0010-service-skill-registry.sql"));
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      drop index if exists public.agent_operations_service_idx;
      alter table public.agent_operations
        drop constraint if exists agent_operations_activation_version_check,
        drop column if exists activation_version,
        drop column if exists skill_revision_id,
        drop column if exists skill_id;
      drop function if exists public.end_agent_service(uuid);
      drop function if exists public.decide_agent_service_offer(uuid, uuid, boolean);
      drop function if exists public.create_agent_service_offer(uuid, uuid, uuid, uuid, integer, text, text, text, text, integer, integer);
      drop table if exists public.agent_service_offers;
      drop table if exists public.agent_service_sessions;
      drop table if exists public.skill_tool_permissions;
      drop function if exists public.rebuild_mcp_skill_tool_permissions(uuid);
    `);
  }
}

class McpSkillCatalogCutover1700000000011 implements MigrationInterface {
  name = "McpSkillCatalogCutover1700000000011";

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(readSql("0011-mcp-skill-catalog-cutover.sql"));
  }

  async down(): Promise<void> {
    return Promise.reject(new Error("The MCP-only skill cutover is not reversible."));
  }
}

class ServiceSkillReadiness1700000000012 implements MigrationInterface {
  name = "ServiceSkillReadiness1700000000012";

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(readSql("0012-service-skill-readiness.sql"));
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`drop function if exists public.remap_legacy_service_drafts(uuid);`);
  }
}

class ServicePlan1700000000013 implements MigrationInterface {
  name = "ServicePlan1700000000013";

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(readSql("0013-service-plan.sql"));
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      drop function if exists public.set_agent_service_plan_status(uuid, uuid, text, uuid, text);
      drop function if exists public.replace_agent_service_plan(uuid, jsonb);
      drop table if exists public.agent_service_plan_items;
    `);
  }
}

class InteractiveFormDrafts1700000000014 implements MigrationInterface {
  name = "InteractiveFormDrafts1700000000014";

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(readSql("0014-interactive-form-drafts.sql"));
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      drop trigger if exists agent_service_sessions_form_draft_sync
        on public.agent_service_sessions;
      drop trigger if exists agent_operations_form_draft_submission
        on public.agent_operations;
      drop function if exists public.sync_agent_form_draft_service();
      drop function if exists public.sync_agent_form_draft_submission();
      drop function if exists public.attach_agent_form_draft_operation(uuid, text, uuid, integer);
      drop function if exists public.save_agent_form_draft(uuid, text, integer, text, text, jsonb, jsonb);
      drop function if exists public.form_draft_definition_field(jsonb, text);
      drop function if exists public.open_agent_form_draft(uuid, text, jsonb, jsonb, text, integer);
      drop function if exists public.close_agent_form_drafts_for_service(uuid, uuid);
      drop function if exists public.expire_agent_form_drafts();
      drop table if exists public.agent_form_proposals;
      drop table if exists public.agent_form_document_consents;
      drop table if exists public.agent_form_draft_documents;
      drop table if exists public.agent_form_draft_fields;
      drop table if exists public.agent_form_drafts;
      drop table if exists public.agent_service_form_settings;
      drop index if exists public.agent_attachments_form_purpose_idx;
      alter table public.agent_attachments
        drop constraint if exists agent_attachments_upload_purpose_check,
        drop constraint if exists agent_attachments_form_field_key_check,
        drop column if exists upload_purpose,
        drop column if exists form_field_key;
    `);
  }
}

class RemovePendingFormProposals1700000000015 implements MigrationInterface {
  name = "RemovePendingFormProposals1700000000015";

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(readSql("0015-remove-pending-form-proposals.sql"));
  }

  async down(): Promise<void> {
    return Promise.reject(new Error("Closing legacy form proposals is not reversible."));
  }
}

class KnowledgeFederatedRetrieval1700000000016 implements MigrationInterface {
  name = "KnowledgeFederatedRetrieval1700000000016";

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(readSql("0016-knowledge-federated-retrieval.sql"));
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      drop function if exists public.set_knowledge_space_public_read(uuid, boolean, uuid, text);
      drop function if exists public.knowledge_authorized_spaces(uuid);
      drop table if exists public.knowledge_space_access_policies;
      alter table public.knowledge_spaces
        drop column if exists topic,
        drop column if exists display_name;
    `);
  }
}

class McpPublicationAndOwnership1700000000017 implements MigrationInterface {
  name = "McpPublicationAndOwnership1700000000017";

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(readSql("0017-mcp-publication-and-ownership.sql"));
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      drop function if exists public.set_mcp_connection_publication(uuid, uuid, boolean, integer);
      drop function if exists public.mcp_connection_runtime_eligible(uuid);
      drop view if exists public.mcp_runtime_connections;
      drop trigger if exists mcp_connections_identity_guard on public.mcp_connections;
      drop function if exists private.guard_mcp_connection_identity();
      drop trigger if exists mcp_connections_endpoint_owner_unique on public.mcp_connections;
      drop function if exists private.assert_mcp_endpoint_owner_unique();
      drop trigger if exists mcp_connections_endpoint_identity on public.mcp_connections;
      drop function if exists private.set_mcp_endpoint_identity();
      drop function if exists private.canonical_mcp_endpoint(text);
      drop table if exists public.mcp_endpoint_aliases;
      drop index if exists public.mcp_connections_endpoint_identity_idx;
      drop index if exists public.mcp_tools_active_connection_name_key;
      drop table if exists public.mcp_skill_revisions;
      alter table public.mcp_connections
        drop constraint if exists mcp_connections_publication_shape_check,
        drop constraint if exists mcp_connections_published_revision_check,
        drop column if exists published_revision,
        drop column if exists published_at,
        drop column if exists published_by,
        drop column if exists endpoint_identity;
      alter table public.mcp_tools drop column if exists admin_disabled;
      alter table public.mcp_skills drop column if exists admin_disabled;
    `);
  }
}

class McpPublishedToolset1700000000018 implements MigrationInterface {
  name = "McpPublishedToolset1700000000018";

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(readSql("0018-mcp-published-toolset.sql"));
  }

  down(): Promise<void> {
    return Promise.reject(
      new Error("Restoring the draft-empties-published-toolset behaviour is not reversible."),
    );
  }
}

class McpDraftIsolationAndSessionLifecycle1700000000019 implements MigrationInterface {
  name = "McpDraftIsolationAndSessionLifecycle1700000000019";

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(readSql("0019-mcp-draft-isolation-and-session-lifecycle.sql"));
  }

  down(): Promise<void> {
    return Promise.reject(
      new Error("Restoring the draft-deactivates-published-skills behaviour is not reversible."),
    );
  }
}

class RoutingContractsCatalog1700000000020 implements MigrationInterface {
  name = "RoutingContractsCatalog1700000000020";

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(readSql("0020-routing-contracts-catalog.sql"));
  }

  down(queryRunner: QueryRunner): Promise<void> {
    return queryRunner.query(`
      drop table if exists public.agent_service_candidates;
      alter table public.mcp_skill_revisions drop column if exists public_metadata;
    `);
  }
}

class TurnIdempotency1700000000021 implements MigrationInterface {
  name = "TurnIdempotency1700000000021";

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(readSql("0021-turn-idempotency.sql"));
  }

  async down(_queryRunner: QueryRunner): Promise<void> {
    return Promise.reject(new Error("Turn idempotency repair is not reversible."));
  }
}

class ServiceOfferUnavailable1700000000022 implements MigrationInterface {
  name = "ServiceOfferUnavailable1700000000022";

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(readSql("0022-service-offer-unavailable.sql"));
  }

  down(queryRunner: QueryRunner): Promise<void> {
    return queryRunner.query(
      `drop function if exists public.close_agent_service_offer_unavailable(uuid, uuid, integer);`,
    );
  }
}

class McpPublicationRevisionValidation1700000000023 implements MigrationInterface {
  name = "McpPublicationRevisionValidation1700000000023";

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(readSql("0023-mcp-publication-revision-validation.sql"));
  }

  down(): Promise<void> {
    return Promise.reject(
      new Error("Restoring publication without revision cleanup is not reversible."),
    );
  }
}

class ServiceOfferHistory1700000000024 implements MigrationInterface {
  name = "ServiceOfferHistory1700000000024";

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(readSql("0024-service-offer-history.sql"));
  }

  down(): Promise<void> {
    return Promise.reject(
      new Error("Restoring service offer history without snapshot detail is not reversible."),
    );
  }
}

export class McpEndpointConsolidation1700000000025 implements MigrationInterface {
  name = "McpEndpointConsolidation1700000000025";

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(readSql("0025-mcp-endpoint-consolidation.sql"));
  }

  down(): Promise<void> {
    return Promise.reject(
      new Error("Consolidating duplicate MCP connections and endpoint identity is not reversible."),
    );
  }
}

export class ParseLeaseFinalization1700000000026 implements MigrationInterface {
  name = "ParseLeaseFinalization1700000000026";

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(readSql("0026-parse-lease-finalization.sql"));
  }

  down(): Promise<void> {
    return Promise.reject(new Error("Parse lease finalization cannot be safely reverted."));
  }
}

export const migrations = [
  Baseline1700000000001,
  LocalIdentity1700000000002,
  RemoveSkillCreator1700000000003,
  RemoveInvitationsAndEmail1700000000004,
  KnowledgePublicationClaim1700000000005,
  WebScrapeMarkdownDraft1700000000006,
  SkillLifecycleUpdatedBy1700000000007,
  KnowledgeGenerationsAndAgentOperations1700000000008,
  McpInstitutionIntegration1700000000009,
  ServiceSkillRegistry1700000000010,
  McpSkillCatalogCutover1700000000011,
  ServiceSkillReadiness1700000000012,
  ServicePlan1700000000013,
  InteractiveFormDrafts1700000000014,
  RemovePendingFormProposals1700000000015,
  KnowledgeFederatedRetrieval1700000000016,
  McpPublicationAndOwnership1700000000017,
  McpPublishedToolset1700000000018,
  McpDraftIsolationAndSessionLifecycle1700000000019,
  RoutingContractsCatalog1700000000020,
  TurnIdempotency1700000000021,
  ServiceOfferUnavailable1700000000022,
  McpPublicationRevisionValidation1700000000023,
  ServiceOfferHistory1700000000024,
  McpEndpointConsolidation1700000000025,
  ParseLeaseFinalization1700000000026,
];
