import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createTestApp,
  integrationHeaders,
  requestWithDocumentContent,
  validBirthRequest,
  type TestApp,
} from "./helpers";

let context: TestApp;

beforeAll(async () => {
  context = await createTestApp();
});

afterAll(async () => {
  await context.close();
});

async function storedFiles(): Promise<string[]> {
  const entries = await readdir(context.documentDir, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));
}

describe("Dukcapil integration submissions", () => {
  it("is idempotent without a verification code", async () => {
    const body = validBirthRequest();
    const headers = integrationHeaders({
      "Idempotency-Key": "11111111-1111-4111-8111-111111111111",
    });
    const first = await request(context.app.getHttpServer())
      .post("/integration/v1/birth_certificate")
      .set(headers)
      .send(body);
    const second = await request(context.app.getHttpServer())
      .post("/integration/v1/birth_certificate")
      .set(headers)
      .send(body);

    expect(first.status).toBe(200);
    expect(first.body.status).toBe("submitted");
    expect(first.body.ticket_number).toMatch(/^DKP-/);
    expect(first.body.verification_code).toBeUndefined();
    expect(second.status).toBe(200);
    expect(second.body.status).toBe("duplicate");
    expect(second.body.ticket_number).toBe(first.body.ticket_number);
  });

  it("reconciles a submitted request by idempotency key", async () => {
    const body = validBirthRequest();
    const key = "11111111-1111-4111-8111-111111111199";
    const submitted = await request(context.app.getHttpServer())
      .post("/integration/v1/birth_certificate")
      .set(integrationHeaders({ "Idempotency-Key": key }))
      .send(body);
    expect(submitted.status).toBe(200);

    const found = await request(context.app.getHttpServer())
      .post("/integration/v1/birth_certificate/reconcile")
      .set(integrationHeaders())
      .send({ idempotency_key: key });
    expect(found.status).toBe(200);
    expect(found.body).toMatchObject({
      found: true,
      ticket_number: submitted.body.ticket_number,
    });

    const missing = await request(context.app.getHttpServer())
      .post("/integration/v1/birth_certificate/reconcile")
      .set(integrationHeaders())
      .send({ idempotency_key: "22222222-2222-4222-8222-222222222222" });
    expect(missing.status).toBe(200);
    expect(missing.body.found).toBe(false);
  });

  it("persists document bytes and rejects a checksum mismatch", async () => {
    const { body, rawByFilename } = requestWithDocumentContent();
    const submitted = await request(context.app.getHttpServer())
      .post("/integration/v1/birth_certificate")
      .set(integrationHeaders({ "Idempotency-Key": "11111111-1111-4111-8111-111111111112" }))
      .send(body);

    expect(submitted.status).toBe(200);
    const files = await storedFiles();
    const contents = await Promise.all(files.map((path) => readFile(path)));
    expect(contents.map((content) => content.toString()).sort()).toEqual(
      Object.values(rawByFilename)
        .map((content) => content.toString())
        .sort(),
    );

    const invalid = requestWithDocumentContent();
    requiredValue(invalid.body.documents[0]).sha256 = "0".repeat(64);
    const rejected = await request(context.app.getHttpServer())
      .post("/integration/v1/birth_certificate")
      .set(integrationHeaders({ "Idempotency-Key": "11111111-1111-4111-8111-111111111113" }))
      .send(invalid.body);

    expect(rejected.status).toBe(422);
    expect(rejected.body.detail).toBe("Berkas tidak valid");
  });

  it("does not write document bytes twice for a duplicate submission", async () => {
    const { body } = requestWithDocumentContent();
    const headers = integrationHeaders({
      "Idempotency-Key": "11111111-1111-4111-8111-111111111114",
    });
    const before = (await storedFiles()).length;
    const first = await request(context.app.getHttpServer())
      .post("/integration/v1/birth_certificate")
      .set(headers)
      .send(body);
    const afterFirst = (await storedFiles()).length;
    const second = await request(context.app.getHttpServer())
      .post("/integration/v1/birth_certificate")
      .set(headers)
      .send(body);
    const afterSecond = (await storedFiles()).length;

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.body.status).toBe("duplicate");
    expect(afterFirst - before).toBe(3);
    expect(afterSecond).toBe(afterFirst);
  });

  it("returns a status page by ticket without exposing NIK", async () => {
    const created = await request(context.app.getHttpServer())
      .post("/integration/v1/birth_certificate")
      .set(integrationHeaders({ "Idempotency-Key": "22222222-2222-4222-8222-222222222222" }))
      .send(validBirthRequest());
    const result = await request(context.app.getHttpServer())
      .post("/integration/v1/status")
      .set(integrationHeaders())
      .send({ ticket_number: created.body.ticket_number });

    expect(result.status).toBe(200);
    expect(result.body.page).toBe(1);
    expect(result.body.page_size).toBe(1);
    expect(result.body.total_items).toBe(1);
    expect(result.body.items[0].status).toBe("submitted");
    expect(result.text).not.toContain("3507010203040506");
  });

  it("returns NIK history newest first with stable pagination", async () => {
    const tickets: string[] = [];
    for (let index = 0; index < 6; index += 1) {
      const body = validBirthRequest();
      body.payload["full_name"] = `Warga ${String(index)}`;
      const result = await request(context.app.getHttpServer())
        .post("/integration/v1/birth_certificate")
        .set(integrationHeaders({ "Idempotency-Key": `nik-history-${String(index)}` }))
        .send(body);
      expect(result.status).toBe(200);
      tickets.push(result.body.ticket_number);
    }

    const firstPage = await request(context.app.getHttpServer())
      .post("/integration/v1/status")
      .set(integrationHeaders())
      .send({ nik: "3507010203040506", page: 1, page_size: 3 });
    const secondPage = await request(context.app.getHttpServer())
      .post("/integration/v1/status")
      .set(integrationHeaders())
      .send({ nik: "3507010203040506", page: 2, page_size: 3 });

    expect(firstPage.status).toBe(200);
    expect(firstPage.body.total_items).toBeGreaterThanOrEqual(6);
    expect(firstPage.body.total_pages).toBe(Math.ceil(firstPage.body.total_items / 3));
    const newest = [...tickets].reverse();
    expect(
      firstPage.body.items.map((item: { ticket_number: string }) => item.ticket_number),
    ).toEqual(newest.slice(0, 3));
    expect(
      secondPage.body.items.map((item: { ticket_number: string }) => item.ticket_number),
    ).toEqual(newest.slice(3, 6));
    for (const item of firstPage.body.items) expect(item.nik).toBeUndefined();
  });

  it("requires exactly one status identifier and rejects unknown fields", async () => {
    const server = context.app.getHttpServer();
    const both = await request(server)
      .post("/integration/v1/status")
      .set(integrationHeaders())
      .send({ ticket_number: "DKP-UNKNOWN", nik: "3507010203040506" });
    const neither = await request(server)
      .post("/integration/v1/status")
      .set(integrationHeaders())
      .send({});
    const legacy = await request(server)
      .post("/integration/v1/status")
      .set(integrationHeaders())
      .send({ ticket_number: "DKP-UNKNOWN", verification_code: "legacy" });
    const paginatedTicket = await request(server)
      .post("/integration/v1/status")
      .set(integrationHeaders())
      .send({ ticket_number: "DKP-UNKNOWN", page: 2 });

    expect(both.status).toBe(422);
    expect(neither.status).toBe(422);
    expect(legacy.status).toBe(422);
    expect(paginatedTicket.status).toBe(422);
  });

  it("rejects a reused idempotency key with a different payload", async () => {
    const key = "conflict-idempotency-key-0001";
    const body = validBirthRequest();
    const first = await request(context.app.getHttpServer())
      .post("/integration/v1/birth_certificate")
      .set(integrationHeaders({ "Idempotency-Key": key }))
      .send(body);
    const changed = validBirthRequest();
    changed.payload["full_name"] = "Nama Berbeda";
    const second = await request(context.app.getHttpServer())
      .post("/integration/v1/birth_certificate")
      .set(integrationHeaders({ "Idempotency-Key": key }))
      .send(changed);

    expect(first.status).toBe(200);
    expect(second.status).toBe(409);
    expect(second.body.detail).toBe("Idempotency-Key sudah dipakai untuk payload lain");
  });

  it("requires an idempotency key for submissions", async () => {
    const response = await request(context.app.getHttpServer())
      .post("/integration/v1/birth_certificate")
      .set(integrationHeaders())
      .send(validBirthRequest());
    expect(response.status).toBe(400);
    expect(response.body.detail).toBe("Idempotency-Key wajib diisi");
  });
});

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}
