import { createHash, createHmac } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { INestApplication } from "@nestjs/common";
import { Server } from "node:net";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { AppModule } from "../src/app.module";
import { configureApp } from "../src/app.setup";

export const INTEGRATION_TOKEN = "integration-secret";
export const ADMIN_USERNAME = "admin-test";
export const ADMIN_PASSWORD = "password-test-123";
export const SESSION_SECRET = "test-session-secret-that-is-long-enough-32";
export const ADMIN_ORIGIN = "http://testserver";

export interface TestApp {
  app: INestApplication;
  root: string;
  databaseUrl: string;
  documentDir: string;
  close(): Promise<void>;
}

export function applyEnvironment(databaseUrl: string, documentDir: string): void {
  process.env["DUKCAPIL_DATABASE_URL"] = databaseUrl;
  process.env["DUKCAPIL_INTEGRATION_TOKEN"] = INTEGRATION_TOKEN;
  process.env["DUKCAPIL_ADMIN_USERNAME"] = ADMIN_USERNAME;
  process.env["DUKCAPIL_ADMIN_PASSWORD"] = ADMIN_PASSWORD;
  process.env["DUKCAPIL_SESSION_SECRET"] = SESSION_SECRET;
  process.env["DUKCAPIL_SESSION_EXPIRE_MINUTES"] = "480";
  process.env["DUKCAPIL_COOKIE_SECURE"] = "false";
  process.env["DUKCAPIL_COOKIE_SAMESITE"] = "strict";
  process.env["DUKCAPIL_ADMIN_ORIGINS"] = ADMIN_ORIGIN;
  process.env["DUKCAPIL_DOCUMENT_STORAGE_DIR"] = documentDir;
  process.env["DUKCAPIL_LOGIN_RATE_LIMIT_PER_MINUTE"] = "10";
  delete process.env["DATABASE_URL"];
}

export async function createTestApp(
  options: {
    databaseUrl?: string | undefined;
    documentDir?: string | undefined;
    root?: string | undefined;
  } = {},
): Promise<TestApp> {
  const root = options.root ?? (await mkdtemp(join(tmpdir(), "dukcapil-api-")));
  const databaseUrl =
    options.databaseUrl ?? `sqlite:///${join(root, "dukcapil.db").replace(/\\/g, "/")}`;
  const documentDir = options.documentDir ?? join(root, "documents");
  applyEnvironment(databaseUrl, documentDir);

  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = moduleRef.createNestApplication();
  configureApp(app);
  await app.init();

  return {
    app,
    root,
    databaseUrl,
    documentDir,
    async close() {
      await app.close();
      if (!options.root) await rm(root, { recursive: true, force: true });
    },
  };
}

export function integrationHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return { "X-Integration-Token": INTEGRATION_TOKEN, ...extra };
}

export interface BirthDocument {
  field_key: string;
  filename: string;
  mime_type: string;
  size_bytes: number;
  data?: string | undefined;
  sha256?: string | undefined;
}

export interface BirthRequest {
  payload: Record<string, string>;
  documents: BirthDocument[];
}

export function validBirthRequest(): BirthRequest {
  return {
    payload: {
      full_name: "Sari Wijaya",
      nik: "3507010203040506",
      birth_date: "2020-01-02",
      birth_place: "Bojonegoro",
      father_name: "Budi Wijaya",
      mother_name: "Rina Wijaya",
    },
    documents: [
      {
        field_key: "birth_statement",
        filename: "surat-lahir.pdf",
        mime_type: "application/pdf",
        size_bytes: 1200,
      },
      {
        field_key: "family_card",
        filename: "kk.png",
        mime_type: "image/png",
        size_bytes: 900,
      },
      {
        field_key: "parent_id",
        filename: "orang-tua.jpg",
        mime_type: "image/jpeg",
        size_bytes: 800,
      },
    ],
  };
}

export function requestWithDocumentContent(): {
  body: BirthRequest;
  rawByFilename: Record<string, Buffer>;
} {
  const body = validBirthRequest();
  const rawByFilename: Record<string, Buffer> = {};
  body.documents.forEach((document, index) => {
    const raw = Buffer.from(`synthetic-dukcapil-document-${String(index)}`);
    rawByFilename[document.filename] = raw;
    Object.assign(document, {
      size_bytes: raw.length,
      data: raw.toString("base64"),
      sha256: createHash("sha256").update(raw).digest("hex"),
    });
  });
  return { body, rawByFilename };
}

export function login(app: INestApplication, password = ADMIN_PASSWORD) {
  return request(httpServer(app))
    .post("/api/auth/login")
    .set("Origin", ADMIN_ORIGIN)
    .send({ username: ADMIN_USERNAME, password });
}

export function cookieHeaders(setCookie: string | string[] | undefined): string {
  const values = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  return values.map((value) => value.split(";")[0] ?? "").join("; ");
}

export function signedToken(
  subject: string,
  options: { secret?: string | undefined; expiresInSeconds?: number | undefined } = {},
): string {
  const secret = options.secret ?? SESSION_SECRET;
  const expiresInSeconds = options.expiresInSeconds ?? 3600;
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(
    JSON.stringify({ sub: subject, exp: Math.floor(Date.now() / 1000) + expiresInSeconds }),
  ).toString("base64url");
  const signature = createHmac("sha256", secret).update(`${header}.${payload}`).digest("base64url");
  return `${header}.${payload}.${signature}`;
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

export function dateOf(value: unknown): Date {
  return new Date(textOf(value));
}

export function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}

export function numberOf(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error("Nilai bukan angka");
  return value;
}
