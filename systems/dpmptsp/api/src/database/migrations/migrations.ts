import type { MigrationInterface, QueryRunner } from "typeorm";
import { z } from "zod";

const APPLICATION_INDEXES = [
  'CREATE INDEX IF NOT EXISTS "ix_dpmptsp_applications_service_code" ON "dpmptsp_applications" ("service_code")',
  'CREATE INDEX IF NOT EXISTS "ix_dpmptsp_applications_status" ON "dpmptsp_applications" ("status")',
  'CREATE UNIQUE INDEX IF NOT EXISTS "ix_dpmptsp_applications_ticket_number" ON "dpmptsp_applications" ("ticket_number")',
  'CREATE UNIQUE INDEX IF NOT EXISTS "ix_dpmptsp_applications_idempotency_key" ON "dpmptsp_applications" ("idempotency_key")',
  'CREATE INDEX IF NOT EXISTS "ix_dpmptsp_applications_nik" ON "dpmptsp_applications" ("nik")',
];

const EVENT_INDEXES = [
  'CREATE INDEX IF NOT EXISTS "ix_dpmptsp_application_events_application_id" ON "dpmptsp_application_events" ("application_id")',
  'CREATE INDEX IF NOT EXISTS "ix_dpmptsp_application_events_actor_admin_id" ON "dpmptsp_application_events" ("actor_admin_id")',
];

export class InitialDpmptspSchema1700000000001 implements MigrationInterface {
  name = "InitialDpmptspSchema1700000000001";

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "dpmptsp_applications" (
        "id" varchar(36) PRIMARY KEY NOT NULL,
        "ticket_number" varchar(40) NOT NULL,
        "service_code" varchar(80) NOT NULL,
        "nik" varchar(16),
        "status" varchar(32) NOT NULL DEFAULT 'submitted',
        "request_hash" varchar(64) NOT NULL,
        "idempotency_key" varchar(100) NOT NULL,
        "payload_json" text NOT NULL,
        "documents_json" text NOT NULL,
        "created_at" datetime NOT NULL,
        "updated_at" datetime NOT NULL
      )
    `);
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "dpmptsp_application_events" (
        "id" varchar(36) PRIMARY KEY NOT NULL,
        "application_id" varchar(36) NOT NULL,
        "status" varchar(32) NOT NULL,
        "reason" varchar(1000) NOT NULL DEFAULT '',
        "actor_admin_id" varchar(36),
        "created_at" datetime NOT NULL
      )
    `);
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "dpmptsp_admin_users" (
        "id" varchar(36) PRIMARY KEY NOT NULL,
        "username" varchar(100) NOT NULL,
        "hashed_password" varchar(255) NOT NULL,
        "is_active" boolean NOT NULL DEFAULT 1,
        "created_at" datetime NOT NULL,
        "updated_at" datetime NOT NULL
      )
    `);
  }

  down(): Promise<void> {
    return Promise.reject(new Error("The DPMPTSP initial schema is not reversible."));
  }
}

export class LegacyDpmptspCompatibility1700000000002 implements MigrationInterface {
  name = "LegacyDpmptspCompatibility1700000000002";

  async up(queryRunner: QueryRunner): Promise<void> {
    if (await queryRunner.hasTable("dpmptsp_applications")) {
      if (!(await queryRunner.hasColumn("dpmptsp_applications", "nik"))) {
        await queryRunner.query('ALTER TABLE "dpmptsp_applications" ADD COLUMN "nik" varchar(16)');
      }
      const rows = z
        .array(z.object({ id: z.string(), payload_json: z.string() }))
        .parse(
          await queryRunner.query(
            'SELECT "id", "payload_json" FROM "dpmptsp_applications" WHERE "nik" IS NULL OR "nik" = \'\'',
          ),
        );
      for (const row of rows) {
        try {
          const payload: unknown = JSON.parse(row.payload_json);
          const candidate =
            typeof payload === "object" &&
            payload !== null &&
            "nik" in payload &&
            typeof payload.nik === "string"
              ? payload.nik.trim()
              : "";
          if (!/^\d{16}$/.test(candidate)) continue;
          await queryRunner.query('UPDATE "dpmptsp_applications" SET "nik" = ? WHERE "id" = ?', [
            candidate,
            row.id,
          ]);
        } catch {
          continue;
        }
      }
    }

    if (await queryRunner.hasTable("dpmptsp_application_events")) {
      if (!(await queryRunner.hasColumn("dpmptsp_application_events", "actor_admin_id"))) {
        await queryRunner.query(
          'ALTER TABLE "dpmptsp_application_events" ADD COLUMN "actor_admin_id" varchar(36)',
        );
      }
    }

    for (const statement of [...APPLICATION_INDEXES, ...EVENT_INDEXES]) {
      await queryRunner.query(statement);
    }
    await queryRunner.query(
      'CREATE UNIQUE INDEX IF NOT EXISTS "ix_dpmptsp_admin_users_username" ON "dpmptsp_admin_users" ("username")',
    );
  }

  down(): Promise<void> {
    return Promise.reject(
      new Error("DPMPTSP legacy compatibility is additive and not reversible."),
    );
  }
}

export class DropDpmptspVerificationCode1700000000003 implements MigrationInterface {
  name = "DropDpmptspVerificationCode1700000000003";

  async up(queryRunner: QueryRunner): Promise<void> {
    if (
      (await queryRunner.hasTable("dpmptsp_applications")) &&
      (await queryRunner.hasColumn("dpmptsp_applications", "verification_code"))
    ) {
      await queryRunner.query('ALTER TABLE "dpmptsp_applications" DROP COLUMN "verification_code"');
    }
  }

  down(): Promise<void> {
    return Promise.reject(
      new Error("Removing the legacy verification code column is not reversible."),
    );
  }
}
