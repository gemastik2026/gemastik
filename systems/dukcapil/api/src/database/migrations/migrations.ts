import type { MigrationInterface, QueryRunner } from "typeorm";

const FINAL_APPLICATION_COLUMNS = `
  "id" varchar(36) PRIMARY KEY NOT NULL,
  "ticket_number" varchar(40) NOT NULL,
  "service_code" varchar(80) NOT NULL,
  "nik" varchar(16),
  "status" varchar(32) NOT NULL DEFAULT ('submitted'),
  "request_hash" varchar(64) NOT NULL,
  "idempotency_key" varchar(100) NOT NULL,
  "payload_json" text NOT NULL,
  "documents_json" text NOT NULL,
  "created_at" datetime NOT NULL,
  "updated_at" datetime NOT NULL
`;

const FINAL_EVENT_COLUMNS = `
  "id" varchar(36) PRIMARY KEY NOT NULL,
  "application_id" varchar(36) NOT NULL,
  "status" varchar(32) NOT NULL,
  "reason" varchar(1000) NOT NULL DEFAULT (''),
  "actor_admin_id" varchar(36),
  "created_at" datetime NOT NULL
`;

const FINAL_ADMIN_COLUMNS = `
  "id" varchar(36) PRIMARY KEY NOT NULL,
  "username" varchar(100) NOT NULL,
  "hashed_password" varchar(255) NOT NULL,
  "is_active" boolean NOT NULL DEFAULT (1),
  "created_at" datetime NOT NULL,
  "updated_at" datetime NOT NULL
`;

async function tableExists(queryRunner: QueryRunner, table: string): Promise<boolean> {
  const rows = (await queryRunner.query(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
    [table],
  )) as Array<{ name: string }>;
  return rows.length > 0;
}

async function columns(queryRunner: QueryRunner, table: string) {
  return (await queryRunner.query(
    `SELECT name, type, "notnull" AS not_null, dflt_value FROM pragma_table_info('${table}')`,
  )) as Array<{ name: string; type: string; not_null: number; dflt_value: string | null }>;
}

async function hasColumn(
  queryRunner: QueryRunner,
  table: string,
  column: string,
): Promise<boolean> {
  return (await columns(queryRunner, table)).some((item) => item.name === column);
}

async function createApplicationIndexes(queryRunner: QueryRunner): Promise<void> {
  await queryRunner.query(
    'CREATE UNIQUE INDEX IF NOT EXISTS "ix_dukcapil_applications_ticket_number" ON "dukcapil_applications" ("ticket_number")',
  );
  await queryRunner.query(
    'CREATE INDEX IF NOT EXISTS "ix_dukcapil_applications_service_code" ON "dukcapil_applications" ("service_code")',
  );
  await queryRunner.query(
    'CREATE INDEX IF NOT EXISTS "ix_dukcapil_applications_nik" ON "dukcapil_applications" ("nik")',
  );
  await queryRunner.query(
    'CREATE INDEX IF NOT EXISTS "ix_dukcapil_applications_status" ON "dukcapil_applications" ("status")',
  );
  await queryRunner.query(
    'CREATE UNIQUE INDEX IF NOT EXISTS "ix_dukcapil_applications_idempotency_key" ON "dukcapil_applications" ("idempotency_key")',
  );
}

async function createEventIndexes(queryRunner: QueryRunner): Promise<void> {
  await queryRunner.query(
    'CREATE INDEX IF NOT EXISTS "ix_dukcapil_application_events_application_id" ON "dukcapil_application_events" ("application_id")',
  );
  await queryRunner.query(
    'CREATE INDEX IF NOT EXISTS "ix_dukcapil_application_events_actor_admin_id" ON "dukcapil_application_events" ("actor_admin_id")',
  );
}

/**
 * Creates the complete Dukcapil schema on an empty SQLite database.
 *
 * The FastAPI service used SQLModel.metadata.create_all() at runtime, so a
 * database in the field may not have an alembic_version row. Every statement
 * is additive and idempotent; run this baseline over such a database and the
 * legacy upgrade migration will reconcile the remaining columns.
 */
export class Baseline1765000000001 implements MigrationInterface {
  name = "Baseline1765000000001";

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE IF NOT EXISTS "dukcapil_applications" (${FINAL_APPLICATION_COLUMNS})`,
    );
    await queryRunner.query(
      `CREATE TABLE IF NOT EXISTS "dukcapil_application_events" (${FINAL_EVENT_COLUMNS})`,
    );
    await queryRunner.query(
      `CREATE TABLE IF NOT EXISTS "dukcapil_admin_users" (${FINAL_ADMIN_COLUMNS})`,
    );
    if (await hasColumn(queryRunner, "dukcapil_applications", "nik")) {
      await createApplicationIndexes(queryRunner);
    }
    await queryRunner.query(
      'CREATE INDEX IF NOT EXISTS "ix_dukcapil_application_events_application_id" ON "dukcapil_application_events" ("application_id")',
    );
    if (await hasColumn(queryRunner, "dukcapil_application_events", "actor_admin_id")) {
      await queryRunner.query(
        'CREATE INDEX IF NOT EXISTS "ix_dukcapil_application_events_actor_admin_id" ON "dukcapil_application_events" ("actor_admin_id")',
      );
    }
    await queryRunner.query(
      'CREATE UNIQUE INDEX IF NOT EXISTS "ix_dukcapil_admin_users_username" ON "dukcapil_admin_users" ("username")',
    );
  }

  async down(): Promise<void> {
    return Promise.reject(new Error("The Dukcapil baseline is not reversible."));
  }
}

/**
 * Reconciles databases created by the previous Python runtime.
 *
 * The pre-admin-auth MVP schema has no `actor_admin_id`, no `nik`, no admin
 * table, and may still have a NOT NULL `verification_code`. Application rows,
 * events, and stored document bytes are preserved. `verification_code` values
 * are retained and given an empty default so new submissions can omit the
 * retired credential column.
 */
export class LegacyUpgrade1765000000002 implements MigrationInterface {
  name = "LegacyUpgrade1765000000002";

  async up(queryRunner: QueryRunner): Promise<void> {
    if (!(await tableExists(queryRunner, "dukcapil_applications"))) {
      await queryRunner.query(
        `CREATE TABLE "dukcapil_applications" (${FINAL_APPLICATION_COLUMNS})`,
      );
    }

    let applicationColumns = await columns(queryRunner, "dukcapil_applications");
    if (!applicationColumns.some((column) => column.name === "nik")) {
      await queryRunner.query('ALTER TABLE "dukcapil_applications" ADD COLUMN "nik" varchar(16)');
      applicationColumns = await columns(queryRunner, "dukcapil_applications");
    }

    const verificationCode = applicationColumns.find(
      (column) => column.name === "verification_code",
    );
    if (
      verificationCode &&
      verificationCode.not_null === 1 &&
      (verificationCode.dflt_value === null || verificationCode.dflt_value === "")
    ) {
      const legacy = '"dukcapil_applications__legacy_upgrade"';
      await queryRunner.query(`DROP TABLE IF EXISTS ${legacy}`);
      await queryRunner.query(
        `CREATE TABLE ${legacy} (
          ${FINAL_APPLICATION_COLUMNS},
          "verification_code" varchar(80) NOT NULL DEFAULT ('')
        )`,
      );
      await queryRunner.query(
        `INSERT INTO ${legacy} (
          "id", "ticket_number", "service_code", "nik", "status", "request_hash",
          "idempotency_key", "payload_json", "documents_json", "created_at",
          "updated_at", "verification_code"
        )
        SELECT
          "id", "ticket_number", "service_code", "nik", "status", "request_hash",
          "idempotency_key", "payload_json", "documents_json", "created_at",
          "updated_at", COALESCE("verification_code", '')
        FROM "dukcapil_applications"`,
      );
      await queryRunner.query('DROP TABLE "dukcapil_applications"');
      await queryRunner.query(`ALTER TABLE ${legacy} RENAME TO "dukcapil_applications"`);
    }

    if (!(await tableExists(queryRunner, "dukcapil_application_events"))) {
      await queryRunner.query(
        `CREATE TABLE "dukcapil_application_events" (${FINAL_EVENT_COLUMNS})`,
      );
    } else {
      const eventColumns = await columns(queryRunner, "dukcapil_application_events");
      if (!eventColumns.some((column) => column.name === "actor_admin_id")) {
        await queryRunner.query(
          'ALTER TABLE "dukcapil_application_events" ADD COLUMN "actor_admin_id" varchar(36)',
        );
      }
    }

    if (!(await tableExists(queryRunner, "dukcapil_admin_users"))) {
      await queryRunner.query(`CREATE TABLE "dukcapil_admin_users" (${FINAL_ADMIN_COLUMNS})`);
    }

    await createApplicationIndexes(queryRunner);
    await createEventIndexes(queryRunner);
    await queryRunner.query(
      'CREATE UNIQUE INDEX IF NOT EXISTS "ix_dukcapil_admin_users_username" ON "dukcapil_admin_users" ("username")',
    );
  }

  async down(): Promise<void> {
    return Promise.reject(new Error("The Dukcapil legacy upgrade is not reversible."));
  }
}

export const migrations = [Baseline1765000000001, LegacyUpgrade1765000000002];
