import Database from "better-sqlite3";
import { cp, copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  INTEGRATION,
  arrayOf,
  bodyOf,
  createTestApp,
  firstRecord,
  recordArrayOf,
  recordOf,
  requiredValue,
  textOf,
  type TestContext,
} from "./helpers";

const FIXTURES = join(__dirname, "fixtures");
const LEGACY_ENV = {
  DPMPTSP_ADMIN_USERNAME: "legacy-admin",
  DPMPTSP_ADMIN_PASSWORD: "bootstrap-password-must-not-replace-existing",
};

async function queryRows(context: TestContext, sql: string): Promise<Record<string, unknown>[]> {
  const rows: unknown = await context.dataSource.query(sql);
  return recordArrayOf(rows);
}

async function tableColumns(context: TestContext, table: string): Promise<string[]> {
  const rows = await queryRows(context, `PRAGMA table_info("${table}")`);
  return rows.map((row) => textOf(row["name"]));
}

describe("DPMPTSP SQLite migrations", () => {
  it("creates the current schema on an empty database and is idempotent on restart", async () => {
    const directory = await mkdtemp(join(tmpdir(), "dpmptsp-empty-migration-"));
    let context: TestContext | undefined;
    try {
      context = await createTestApp({}, directory);
      expect(await tableColumns(context, "dpmptsp_applications")).toEqual(
        expect.arrayContaining(["nik", "created_at", "updated_at"]),
      );
      expect(await tableColumns(context, "dpmptsp_application_events")).toContain("actor_admin_id");
      const migrations = await queryRows(
        context,
        'SELECT "name" FROM "dpmptsp_migrations" ORDER BY "id"',
      );
      expect(migrations).toHaveLength(3);
      await context.app.close();

      context = await createTestApp({}, directory);
      expect(
        await queryRows(context, 'SELECT COUNT(*) AS "count" FROM "dpmptsp_migrations"'),
      ).toEqual([{ count: 3 }]);
      expect(
        await queryRows(context, 'SELECT COUNT(*) AS "count" FROM "dpmptsp_applications"'),
      ).toEqual([{ count: 0 }]);
    } finally {
      if (context) await context.app.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("only touches DPMPTSP tables when another institution shares the file", async () => {
    const directory = await mkdtemp(join(tmpdir(), "dpmptsp-isolated-migration-"));
    const raw = new Database(join(directory, "dpmptsp.db"));
    raw.exec(`
      CREATE TABLE dukcapil_applications (
        id VARCHAR(36) PRIMARY KEY,
        ticket_number VARCHAR(40) NOT NULL,
        payload_json VARCHAR NOT NULL
      );
      CREATE TABLE dukcapil_application_events (
        id VARCHAR(36) PRIMARY KEY,
        application_id VARCHAR(36) NOT NULL,
        status VARCHAR(32) NOT NULL
      );
      INSERT INTO dukcapil_applications (id, ticket_number, payload_json)
      VALUES ('dukcapil-1', 'DUK-2025-0001', '{"applicant_name":"Warga"}');
      INSERT INTO dukcapil_application_events (id, application_id, status)
      VALUES ('dukcapil-event-1', 'dukcapil-1', 'submitted');
    `);
    raw.close();

    let context: TestContext | undefined;
    try {
      context = await createTestApp({}, directory);
      expect(await tableColumns(context, "dukcapil_application_events")).not.toContain(
        "actor_admin_id",
      );
      expect(
        await queryRows(
          context,
          'SELECT "ticket_number" FROM "dukcapil_applications" WHERE "id" = \'dukcapil-1\'',
        ),
      ).toEqual([{ ticket_number: "DUK-2025-0001" }]);
      const tables = await queryRows(
        context,
        'SELECT "name" FROM "sqlite_master" WHERE "type" = \'table\'',
      );
      expect(tables.map((table) => table["name"])).toContain("dpmptsp_applications");
      expect(tables.map((table) => table["name"])).toContain("dpmptsp_migrations");
      expect(tables.map((table) => table["name"])).toContain("dukcapil_applications");
    } finally {
      if (context) await context.app.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("upgrades a legacy fixture without losing tickets, history, accounts, or documents", async () => {
    const directory = await mkdtemp(join(tmpdir(), "dpmptsp-legacy-migration-"));
    await copyFile(join(FIXTURES, "legacy-dpmptsp.db"), join(directory, "dpmptsp.db"));
    await cp(join(FIXTURES, "legacy-documents"), join(directory, "documents"), {
      recursive: true,
    });

    let context: TestContext | undefined;
    try {
      context = await createTestApp(LEGACY_ENV, directory);
      expect(await tableColumns(context, "dpmptsp_applications")).toContain("nik");
      expect(await tableColumns(context, "dpmptsp_applications")).not.toContain(
        "verification_code",
      );
      expect(await tableColumns(context, "dpmptsp_application_events")).toContain("actor_admin_id");

      const applications = await queryRows(
        context,
        'SELECT "ticket_number", "nik", "status" FROM "dpmptsp_applications"',
      );
      expect(applications).toEqual([
        { ticket_number: "DPM-2025-ABCD1234", nik: "3507010203040506", status: "under_review" },
      ]);
      expect(
        await queryRows(
          context,
          'SELECT "id", "actor_admin_id" FROM "dpmptsp_application_events" ORDER BY "created_at"',
        ),
      ).toEqual([
        { id: "legacy-event-1", actor_admin_id: null },
        { id: "legacy-event-2", actor_admin_id: null },
      ]);
      expect(await queryRows(context, 'SELECT "username" FROM "dpmptsp_admin_users"')).toEqual([
        { username: "legacy-admin" },
      ]);
      expect(
        await queryRows(context, 'SELECT COUNT(*) AS "count" FROM "dpmptsp_migrations"'),
      ).toEqual([{ count: 3 }]);

      const login = await context.agent
        .post("/api/auth/login")
        .set("Origin", "http://testserver")
        .send({ username: "legacy-admin", password: "legacy-password-123" });
      expect(login.status).toBe(200);

      const status = await context.agent
        .post("/integration/v1/status")
        .set(INTEGRATION)
        .send({ ticket_number: "DPM-2025-ABCD1234" });
      expect(status.status).toBe(200);
      const statusBody = bodyOf(status);
      expect(statusBody["total_items"]).toBe(1);
      const statusItem = firstRecord(statusBody["items"]);
      expect(arrayOf(statusItem["events"])).toHaveLength(2);
      expect(statusItem["status"]).toBe("under_review");

      const byNik = await context.agent
        .post("/integration/v1/status")
        .set(INTEGRATION)
        .send({ nik: "3507010203040506" });
      expect(firstRecord(bodyOf(byNik)["items"])["ticket_number"]).toBe("DPM-2025-ABCD1234");

      const detail = await context.agent.get("/api/admin/applications/DPM-2025-ABCD1234");
      expect(detail.status).toBe(200);
      expect(recordOf(bodyOf(detail)["payload"])["facility_name"]).toBe("Klinik Sehat Bojonegoro");
      const document = requiredValue(
        recordArrayOf(bodyOf(detail)["documents"]).find(
          (item) => item["filename"] === "ktp-lama.pdf",
        ),
      );
      expect(document["document_id"]).toBe("legacy-document-identity");
      const downloaded = await context.agent.get(
        "/api/admin/applications/DPM-2025-ABCD1234/documents/legacy-document-identity",
      );
      expect(downloaded.status).toBe(200);
      const downloadedBody: unknown = downloaded.body;
      if (!Buffer.isBuffer(downloadedBody)) throw new Error("Unduhan bukan buffer");
      expect(downloadedBody.toString()).toBe("synthetic-legacy-ktp-pdf");

      await context.app.close();

      context = await createTestApp(LEGACY_ENV, directory);
      expect(
        await queryRows(context, 'SELECT COUNT(*) AS "count" FROM "dpmptsp_migrations"'),
      ).toEqual([{ count: 3 }]);
      expect(
        await queryRows(context, 'SELECT COUNT(*) AS "count" FROM "dpmptsp_applications"'),
      ).toEqual([{ count: 1 }]);
      expect(
        await queryRows(context, 'SELECT COUNT(*) AS "count" FROM "dpmptsp_application_events"'),
      ).toEqual([{ count: 2 }]);
      expect(
        await queryRows(context, 'SELECT COUNT(*) AS "count" FROM "dpmptsp_admin_users"'),
      ).toEqual([{ count: 1 }]);

      const secondLogin = await context.agent
        .post("/api/auth/login")
        .set("Origin", "http://testserver")
        .send({ username: "legacy-admin", password: "legacy-password-123" });
      expect(secondLogin.status).toBe(200);
      const secondDetail = await context.agent.get("/api/admin/applications/DPM-2025-ABCD1234");
      expect(secondDetail.status).toBe(200);
      const secondDetailBody = bodyOf(secondDetail);
      expect(arrayOf(secondDetailBody["events"])).toHaveLength(2);
      expect(arrayOf(secondDetailBody["documents"])).toHaveLength(3);
    } finally {
      if (context) await context.app.close();
      await rm(directory, { recursive: true, force: true });
    }
  });
});
