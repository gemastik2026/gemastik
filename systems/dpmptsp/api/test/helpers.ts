import { createHash } from "node:crypto";
import { Server } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { DataSource } from "typeorm";
import request from "supertest";
import { AppModule } from "../src/app.module";
import { configureApp } from "../src/app.setup";

export const ADMIN = { username: "admin-test", password: "password-test-123" };
export const INTEGRATION = { "X-Integration-Token": "integration-secret" };
export const ORIGIN = { Origin: "http://testserver" };

export type TestContext = {
  app: INestApplication;
  server: Server;
  dataSource: DataSource;
  directory: string;
  databasePath: string;
  documentsPath: string;
  agent: ReturnType<typeof request.agent>;
};

export async function createTestApp(
  overrides: Record<string, string | undefined> = {},
  existingDirectory?: string,
): Promise<TestContext> {
  const directory = existingDirectory ?? (await mkdtemp(join(tmpdir(), "dpmptsp-api-")));
  const databasePath = join(directory, "dpmptsp.db");
  const documentsPath = join(directory, "documents");
  const env: Record<string, string | undefined> = {
    DATABASE_URL: databasePath,
    DPMPTSP_INTEGRATION_TOKEN: "integration-secret",
    DPMPTSP_ADMIN_USERNAME: ADMIN.username,
    DPMPTSP_ADMIN_PASSWORD: ADMIN.password,
    DPMPTSP_SESSION_SECRET: "test-session-secret-that-is-long-enough-32",
    DPMPTSP_SESSION_EXPIRE_MINUTES: "480",
    DPMPTSP_COOKIE_SECURE: "false",
    DPMPTSP_COOKIE_SAMESITE: "strict",
    DPMPTSP_COOKIE_DOMAIN: undefined,
    DPMPTSP_ADMIN_ORIGINS: "http://testserver",
    DPMPTSP_DOCUMENT_STORAGE_DIR: documentsPath,
    DPMPTSP_LOGIN_RATE_LIMIT_PER_MINUTE: "10",
    ...overrides,
  };
  for (const [key, value] of Object.entries(env)) {
    process.env[key] = value ?? "";
  }

  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>({
    logger: false,
    bodyParser: false,
  });
  configureApp(app);
  await app.init();
  const server = httpServer(app);
  return {
    app,
    server,
    dataSource: app.get<DataSource>(DataSource),
    directory,
    databasePath,
    documentsPath,
    agent: request.agent(server),
  };
}

export async function closeTestApp(context: TestContext): Promise<void> {
  await context.app.close();
  await rm(context.directory, { recursive: true, force: true });
}

export async function login(agent: TestContext["agent"]) {
  const response = await agent
    .post("/api/auth/login")
    .set(ORIGIN)
    .send({ username: ADMIN.username, password: ADMIN.password });
  return response;
}

export function validResearchRequest() {
  return {
    payload: {
      applicant_name: "Kampus Bojonegoro",
      applicant_type: "organization",
      project_title: "Pemetaan UMKM Desa",
      location: "Kabupaten Bojonegoro",
      start_date: "2026-09-01",
      end_date: "2026-11-30",
    },
    documents: [
      {
        field_key: "research_letter",
        filename: "surat-penelitian.pdf",
        mime_type: "application/pdf",
        size_bytes: 1200,
      },
      {
        field_key: "proposal",
        filename: "proposal.pdf",
        mime_type: "application/pdf",
        size_bytes: 1400,
      },
    ],
  };
}

export function validHealthWorkerRequest() {
  return {
    payload: {
      applicant_name: "Budi Santoso",
      nik: "3507010203040506",
      profession: "nurse",
      facility_name: "Klinik Sehat Bojonegoro",
      service_address: "Jl. Panglima Sudirman No. 1",
    },
    documents: [
      {
        field_key: "identity",
        filename: "ktp.pdf",
        mime_type: "application/pdf",
        size_bytes: 1200,
      },
      {
        field_key: "diploma",
        filename: "ijazah.pdf",
        mime_type: "application/pdf",
        size_bytes: 1400,
      },
      {
        field_key: "practice_recommendation",
        filename: "rekomendasi.pdf",
        mime_type: "application/pdf",
        size_bytes: 1300,
      },
    ],
  };
}

export function requestWithDocumentContent() {
  const requestBody = validResearchRequest();
  const rawByFilename: Record<string, Buffer> = {};
  requestBody.documents.forEach((document, index) => {
    const raw = Buffer.from(`synthetic-dpmptsp-document-${String(index)}`);
    rawByFilename[document.filename] = raw;
    Object.assign(document, {
      size_bytes: raw.length,
      data: raw.toString("base64"),
      sha256: createHash("sha256").update(raw).digest("hex"),
    });
  });
  return { requestBody, rawByFilename };
}

export function httpServer(app: INestApplication): Server {
  const candidate: unknown = app.getHttpServer();
  if (!(candidate instanceof Server)) throw new Error("Server HTTP tidak tersedia");
  return candidate;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function recordOf(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new Error("Nilai bukan objek");
  return value;
}

export function arrayOf(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new Error("Nilai bukan array");
  return value;
}

export function recordArrayOf(value: unknown): Record<string, unknown>[] {
  return arrayOf(value).map(recordOf);
}

export function firstRecord(value: unknown): Record<string, unknown> {
  const first = recordArrayOf(value)[0];
  if (!first) throw new Error("Data pertama tidak tersedia");
  return first;
}

export function bodyOf(response: { body: unknown }): Record<string, unknown> {
  return recordOf(response.body);
}

export function at(value: unknown, ...path: string[]): unknown {
  let current: unknown = value;
  for (const key of path) current = recordOf(current)[key];
  return current;
}

export function textOf(value: unknown): string {
  if (typeof value !== "string") throw new Error("Nilai bukan teks");
  return value;
}

export function numberOf(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error("Nilai bukan angka");
  return value;
}

export function dateOf(value: unknown): Date {
  return new Date(textOf(value));
}

export function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}
