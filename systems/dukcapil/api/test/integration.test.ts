import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import request from "supertest";
import { bodyOf, firstRecord, httpServer, numberOf, recordArrayOf, textOf } from "./helpers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createTestApp,
  integrationHeaders,
  requestWithDocumentContent,
  validBirthRequest,
  type TestApp,
} from "./helpers";

let context: TestApp;

function server() {
  return httpServer(context.app);
}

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
    const first = await request(server())
      .post("/integration/v1/birth_certificate")
      .set(headers)
      .send(body);
    const second = await request(server())
      .post("/integration/v1/birth_certificate")
      .set(headers)
      .send(body);

    expect(first.status).toBe(200);
    expect(bodyOf(first)["status"]).toBe("submitted");
    expect(bodyOf(first)["ticket_number"]).toMatch(/^DKP-/);
    expect(bodyOf(first)["verification_code"]).toBeUndefined();
    expect(second.status).toBe(200);
    expect(bodyOf(second)["status"]).toBe("duplicate");
    expect(bodyOf(second)["ticket_number"]).toBe(bodyOf(first)["ticket_number"]);
  });

  it("reconciles a submitted request by idempotency key", async () => {
    const body = validBirthRequest();
    const key = "11111111-1111-4111-8111-111111111199";
    const submitted = await request(server())
      .post("/integration/v1/birth_certificate")
      .set(integrationHeaders({ "Idempotency-Key": key }))
      .send(body);
    expect(submitted.status).toBe(200);

    const found = await request(server())
      .post("/integration/v1/birth_certificate/reconcile")
      .set(integrationHeaders())
      .send({ idempotency_key: key });
    expect(found.status).toBe(200);
    expect(bodyOf(found)).toMatchObject({
      found: true,
      ticket_number: bodyOf(submitted)["ticket_number"],
    });

    const missing = await request(server())
      .post("/integration/v1/birth_certificate/reconcile")
      .set(integrationHeaders())
      .send({ idempotency_key: "22222222-2222-4222-8222-222222222222" });
    expect(missing.status).toBe(200);
    expect(bodyOf(missing)["found"]).toBe(false);
  });

  it("persists document bytes and rejects a checksum mismatch", async () => {
    const { body, rawByFilename } = requestWithDocumentContent();
    const submitted = await request(server())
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
    const invalidDocument = invalid.body.documents[0];
    if (!invalidDocument) throw new Error("Dokumen tidak tersedia");
    invalidDocument.sha256 = "0".repeat(64);
    const rejected = await request(server())
      .post("/integration/v1/birth_certificate")
      .set(integrationHeaders({ "Idempotency-Key": "11111111-1111-4111-8111-111111111113" }))
      .send(invalid.body);

    expect(rejected.status).toBe(422);
    expect(bodyOf(rejected)["detail"]).toBe("Berkas tidak valid");
  });

  it("does not write document bytes twice for a duplicate submission", async () => {
    const { body } = requestWithDocumentContent();
    const headers = integrationHeaders({
      "Idempotency-Key": "11111111-1111-4111-8111-111111111114",
    });
    const before = (await storedFiles()).length;
    const first = await request(server())
      .post("/integration/v1/birth_certificate")
      .set(headers)
      .send(body);
    const afterFirst = (await storedFiles()).length;
    const second = await request(server())
      .post("/integration/v1/birth_certificate")
      .set(headers)
      .send(body);
    const afterSecond = (await storedFiles()).length;

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(bodyOf(second)["status"]).toBe("duplicate");
    expect(afterFirst - before).toBe(3);
    expect(afterSecond).toBe(afterFirst);
  });

  it("returns a status page by ticket without exposing NIK", async () => {
    const created = await request(server())
      .post("/integration/v1/birth_certificate")
      .set(integrationHeaders({ "Idempotency-Key": "22222222-2222-4222-8222-222222222222" }))
      .send(validBirthRequest());
    const result = await request(server())
      .post("/integration/v1/status")
      .set(integrationHeaders())
      .send({ ticket_number: bodyOf(created)["ticket_number"] });

    expect(result.status).toBe(200);
    expect(bodyOf(result)["page"]).toBe(1);
    expect(bodyOf(result)["page_size"]).toBe(1);
    expect(bodyOf(result)["total_items"]).toBe(1);
    expect(firstRecord(bodyOf(result)["items"])["status"]).toBe("submitted");
    expect(result.text).not.toContain("3507010203040506");
  });

  it("returns NIK history newest first with stable pagination", async () => {
    const tickets: string[] = [];
    for (let index = 0; index < 6; index += 1) {
      const body = validBirthRequest();
      body.payload["full_name"] = `Warga ${String(index)}`;
      const result = await request(server())
        .post("/integration/v1/birth_certificate")
        .set(integrationHeaders({ "Idempotency-Key": `nik-history-${String(index)}` }))
        .send(body);
      expect(result.status).toBe(200);
      tickets.push(textOf(bodyOf(result)["ticket_number"]));
    }

    const firstPage = await request(server())
      .post("/integration/v1/status")
      .set(integrationHeaders())
      .send({ nik: "3507010203040506", page: 1, page_size: 3 });
    const secondPage = await request(server())
      .post("/integration/v1/status")
      .set(integrationHeaders())
      .send({ nik: "3507010203040506", page: 2, page_size: 3 });

    expect(firstPage.status).toBe(200);
    expect(bodyOf(firstPage)["total_items"]).toBeGreaterThanOrEqual(6);
    expect(bodyOf(firstPage)["total_pages"]).toBe(
      Math.ceil(numberOf(bodyOf(firstPage)["total_items"]) / 3),
    );
    const newest = [...tickets].reverse();
    expect(recordArrayOf(bodyOf(firstPage)["items"]).map((item) => item["ticket_number"])).toEqual(
      newest.slice(0, 3),
    );
    expect(recordArrayOf(bodyOf(secondPage)["items"]).map((item) => item["ticket_number"])).toEqual(
      newest.slice(3, 6),
    );
    for (const item of recordArrayOf(bodyOf(firstPage)["items"])) {
      expect(item["nik"]).toBeUndefined();
    }
  });

  it("requires exactly one status identifier and rejects unknown fields", async () => {
    const http = server();
    const both = await request(http)
      .post("/integration/v1/status")
      .set(integrationHeaders())
      .send({ ticket_number: "DKP-UNKNOWN", nik: "3507010203040506" });
    const neither = await request(http)
      .post("/integration/v1/status")
      .set(integrationHeaders())
      .send({});
    const legacy = await request(http)
      .post("/integration/v1/status")
      .set(integrationHeaders())
      .send({ ticket_number: "DKP-UNKNOWN", verification_code: "legacy" });
    const paginatedTicket = await request(http)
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
    const first = await request(server())
      .post("/integration/v1/birth_certificate")
      .set(integrationHeaders({ "Idempotency-Key": key }))
      .send(body);
    const changed = validBirthRequest();
    changed.payload["full_name"] = "Nama Berbeda";
    const second = await request(server())
      .post("/integration/v1/birth_certificate")
      .set(integrationHeaders({ "Idempotency-Key": key }))
      .send(changed);

    expect(first.status).toBe(200);
    expect(second.status).toBe(409);
    expect(bodyOf(second)["detail"]).toBe("Idempotency-Key sudah dipakai untuk payload lain");
  });

  it("requires an idempotency key for submissions", async () => {
    const response = await request(server())
      .post("/integration/v1/birth_certificate")
      .set(integrationHeaders())
      .send(validBirthRequest());
    expect(response.status).toBe(400);
    expect(bodyOf(response)["detail"]).toBe("Idempotency-Key wajib diisi");
  });
});
