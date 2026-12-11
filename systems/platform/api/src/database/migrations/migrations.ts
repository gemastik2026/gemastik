import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { MigrationInterface, QueryRunner } from "typeorm";

function readSql(name: string): string {
  return readFileSync(join(__dirname, "..", "sql", name), "utf8");
}

export class Baseline1700000000001 implements MigrationInterface {
  name = "Baseline1700000000001";

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(readSql("0001-baseline.sql"));
  }

  down(): Promise<void> {
    return Promise.reject(new Error("The GovAgent baseline is not reversible."));
  }
}

export class LocalIdentity1700000000002 implements MigrationInterface {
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

export class RemoveSkillCreator1700000000003 implements MigrationInterface {
  name = "RemoveSkillCreator1700000000003";

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(readSql("0003-remove-skill-creator.sql"));
  }

  down(): Promise<void> {
    return Promise.reject(new Error("Removing the Skill Creator workflow is not reversible."));
  }
}

export class RemoveInvitationsAndEmail1700000000004 implements MigrationInterface {
  name = "RemoveInvitationsAndEmail1700000000004";

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(readSql("0004-remove-invitations-and-email.sql"));
  }

  down(): Promise<void> {
    return Promise.reject(new Error("Removing invitations and email delivery is not reversible."));
  }
}

export class KnowledgePublicationClaim1700000000005 implements MigrationInterface {
  name = "KnowledgePublicationClaim1700000000005";

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(readSql("0005-knowledge-publication-claim.sql"));
  }

  down(): Promise<void> {
    return Promise.reject(new Error("The publication claim repair is not reversible."));
  }
}

export class WebScrapeMarkdownDraft1700000000006 implements MigrationInterface {
  name = "WebScrapeMarkdownDraft1700000000006";

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(readSql("0006-web-scrape-markdown-draft.sql"));
  }

  down(): Promise<void> {
    return Promise.reject(new Error("The scrape Markdown draft migration is not reversible."));
  }
}

export class SkillLifecycleUpdatedBy1700000000007 implements MigrationInterface {
  name = "SkillLifecycleUpdatedBy1700000000007";

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(readSql("0007-skill-lifecycle-updated-by.sql"));
  }

  down(): Promise<void> {
    return Promise.reject(new Error("The Skill lifecycle repair is not reversible."));
  }
}

export class KnowledgeGenerationsAndAgentOperations1700000000008 implements MigrationInterface {
  name = "KnowledgeGenerationsAndAgentOperations1700000000008";

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(readSql("0008-knowledge-generations-and-agent-operations.sql"));
  }

  down(): Promise<void> {
    return Promise.reject(new Error("Knowledge generations are not reversible."));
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
];
