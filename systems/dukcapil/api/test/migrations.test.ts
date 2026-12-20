import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { createDataSource } from "../src/database/data-source";
import { migrations } from "../src/database/migrations/migrations";
import { sqlitePath } from "../src/config/configuration";
import {
  ADMIN_ORIGIN,
  bodyOf,
  cookieHeaders,
  createTestApp,
  firstRecord,
  httpServer,
  login,
  recordArrayOf,
  recordOf,
  requiredValue,
  type TestApp,
} from "./helpers";

const MIGRATION_NAMES = migrations.map((migration) => migration.name);
const LEGACY_TICKET = "DKP-2025-LEGACY";
const LEGACY_APPLICATION_ID = "11111111-1111-4111-8111-aaaaaaaaaaaa";
const LEGACY_DOCUMENT_ID = "22222222-2222-4222-8222-bbbbbbbbbbbb";
const DOCUMENT_BYTES = Buffer.from("legacy-dukcapil-document");
const tableColumnSchema = z.object({ name: z.string() });

let root: string;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "dukcapil-migration-"));
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

async function migrate(databasePath: string) {
  const dataSource = createDataSource({ database: databasePath });
  await dataSource.initialize();
  try {
    const applied = await dataSource.runMigrations({ transaction: "each" });
    return applied.map((migration) => migration.name);
  } finally {
    await dataSource.destroy();
  }
}

function tableColumns(databasePath: string, table: string): string[] {
  const database = new Database(databasePath, { readonly: true });
  try {
    const rows: unknown = database.prepare(`SELECT name FROM pragma_table_info(?)`).all(table);
    return z
      .array(tableColumnSchema)
      .parse(rows)
      .map((column) => column.name);
  } finally {
    database.close();
  }
}

describe("Dukcapil SQLite migrations", () => {
  it("creates a complete schema on an empty database and is repeatable", async () => {
    const databasePath = join(root, "empty.db");
    expect(await migrate(databasePath)).toEqual(MIGRATION_NAMES);
    expect(tableColumns(databasePath, "dukcapil_applications")).toEqual(
      expect.arrayContaining([
        "id",
        "ticket_number",
        "service_code",
        "nik",
        "status",
        "request_hash",
        "idempotency_key",
        "payload_json",
        "documents_json",
        "created_at",
        "updated_at",
      ]),
    );
    expect(tableColumns(databasePath, "dukcapil_application_events")).toContain("actor_admin_id");
    expect(tableColumns(databasePath, "dukcapil_admin_users")).toEqual(
      expect.arrayContaining(["id", "username", "hashed_password", "is_active"]),
    );
    expect(await migrate(databasePath)).toEqual([]);
  });

  it("upgrades a synthetic pre-actor-admin database without losing rows or files", async () => {
    const databasePath = join(root, "legacy.db");
    const documentDir = join(root, "legacy-documents");
    const database = new Database(databasePath);
    try {
      database.exec(`
        CREATE TABLE dukcapil_applications (
          id VARCHAR(36) PRIMARY KEY,
          ticket_number VARCHAR(40) UNIQUE,
          service_code VARCHAR(80),
          status VARCHAR(32),
          request_hash VARCHAR(64),
          idempotency_key VARCHAR(100) UNIQUE,
          payload_json TEXT,
          documents_json TEXT,
          verification_code VARCHAR(80) NOT NULL,
          created_at DATETIME,
          updated_at DATETIME
        );
        CREATE TABLE dukcapil_application_events (
          id VARCHAR(36) PRIMARY KEY,
          application_id VARCHAR(36),
          status VARCHAR(32),
          reason VARCHAR(1000),
          created_at DATETIME
        );
      `);
      database
        .prepare(
          `INSERT INTO dukcapil_applications
           (id, ticket_number, service_code, status, request_hash, idempotency_key,
            payload_json, documents_json, verification_code, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          LEGACY_APPLICATION_ID,
          LEGACY_TICKET,
          "birth_certificate",
          "submitted",
          "legacy-request-hash",
          "legacy-idempotency-key",
          JSON.stringify({
            full_name: "Warga Lama",
            nik: "3507010203040506",
            birth_date: "2019-03-04",
            birth_place: "Bojonegoro",
            father_name: "Ayah Lama",
            mother_name: "Ibu Lama",
          }),
          JSON.stringify([
            {
              field_key: "birth_statement",
              filename: "legacy.pdf",
              mime_type: "application/pdf",
              size_bytes: DOCUMENT_BYTES.length,
              document_id: LEGACY_DOCUMENT_ID,
              storage_key: `${LEGACY_APPLICATION_ID}/${LEGACY_DOCUMENT_ID}`,
              sha256: "0".repeat(64),
            },
          ]),
          "LEGACY-VERIFICATION",
          "2025-05-01 10:00:00.000000",
          "2025-05-01 10:00:00.000000",
        );
      database
        .prepare(
          `INSERT INTO dukcapil_application_events
           (id, application_id, status, reason, created_at)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .run(
          "33333333-3333-4333-8333-cccccccccccc",
          LEGACY_APPLICATION_ID,
          "submitted",
          "Pengajuan diterima",
          "2025-05-01 10:00:00.000000",
        );
    } finally {
      database.close();
    }
    await mkdir(join(documentDir, LEGACY_APPLICATION_ID), { recursive: true });
    await writeFile(join(documentDir, LEGACY_APPLICATION_ID, LEGACY_DOCUMENT_ID), DOCUMENT_BYTES);

    const databaseUrl = `sqlite:///${databasePath.replace(/\\/g, "/")}`;
    expect(sqlitePath(databaseUrl)).toBe(databasePath.replace(/\\/g, "/"));

    let first: TestApp | null = await createTestApp({
      databaseUrl,
      documentDir,
      root,
    });
    try {
      expect(tableColumns(databasePath, "dukcapil_application_events")).toContain("actor_admin_id");
      expect(tableColumns(databasePath, "dukcapil_applications")).toContain("nik");
      const columns = tableColumns(databasePath, "dukcapil_applications");
      expect(columns).toContain("verification_code");

      const loggedIn = await login(first.app);
      expect(loggedIn.status).toBe(200);
      const cookie = cookieHeaders(loggedIn.headers["set-cookie"]);
      const listing = await request(httpServer(first.app))
        .get("/api/admin/applications")
        .query({ page_size: 50 })
        .set("Cookie", cookie);
      expect(listing.status).toBe(200);
      expect(
        recordArrayOf(bodyOf(listing)["items"]).map((item) => item["ticket_number"]),
      ).toContain(LEGACY_TICKET);

      const detail = await request(httpServer(first.app))
        .get(`/api/admin/applications/${LEGACY_TICKET}`)
        .set("Cookie", cookie);
      expect(detail.status).toBe(200);
      expect(recordOf(bodyOf(detail)["payload"])["nik"]).toBe("3507010203040506");
      const submittedEvent = requiredValue(
        recordArrayOf(bodyOf(detail)["events"]).find((event) => event["status"] === "submitted"),
      );
      expect(submittedEvent["actor_admin_id"]).toBeNull();
      expect(firstRecord(bodyOf(detail)["documents"])["document_id"]).toBe(LEGACY_DOCUMENT_ID);

      const downloaded = await request(httpServer(first.app))
        .get(`/api/admin/applications/${LEGACY_TICKET}/documents/${LEGACY_DOCUMENT_ID}`)
        .set("Cookie", cookie);
      expect(downloaded.status).toBe(200);
      expect(downloaded.body).toEqual(DOCUMENT_BYTES);

      const decision = await request(httpServer(first.app))
        .post(`/api/admin/applications/${LEGACY_TICKET}/decision`)
        .set("Origin", ADMIN_ORIGIN)
        .set("Cookie", cookie)
        .send({ status: "under_review", reason: "Migrasi diperiksa" });
      expect(decision.status).toBe(200);
      expect(
        recordArrayOf(bodyOf(decision)["events"]).some(
          (event) => event["reason"] === "Migrasi diperiksa",
        ),
      ).toBe(true);
    } finally {
      await first.close();
      first = null;
    }

    const restarted = await createTestApp({ databaseUrl, documentDir, root });
    try {
      const loggedIn = await login(restarted.app);
      expect(loggedIn.status).toBe(200);
      const cookie = cookieHeaders(loggedIn.headers["set-cookie"]);
      const detail = await request(httpServer(restarted.app))
        .get(`/api/admin/applications/${LEGACY_TICKET}`)
        .set("Cookie", cookie);
      expect(detail.status).toBe(200);
      expect(bodyOf(detail)["status"]).toBe("under_review");
      expect(
        recordArrayOf(bodyOf(detail)["events"]).some(
          (event) => event["reason"] === "Migrasi diperiksa",
        ),
      ).toBe(true);
      const stored = await readFile(join(documentDir, LEGACY_APPLICATION_ID, LEGACY_DOCUMENT_ID));
      expect(stored).toEqual(DOCUMENT_BYTES);
    } finally {
      await restarted.close();
    }
  });
});
