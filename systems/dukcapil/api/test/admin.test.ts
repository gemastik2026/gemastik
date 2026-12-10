import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  ADMIN_ORIGIN,
  cookieHeaders,
  createTestApp,
  integrationHeaders,
  login,
  requestWithDocumentContent,
  validBirthRequest,
  type TestApp,
} from "./helpers";

let context: TestApp;
let cookie: string;

function server() {
  return context.app.getHttpServer();
}

async function createApplication(key: string, body = validBirthRequest()) {
  return request(server())
    .post("/integration/v1/birth_certificate")
    .set(integrationHeaders({ "Idempotency-Key": key }))
    .send(body);
}

beforeAll(async () => {
  context = await createTestApp();
  const response = await login(context.app);
  cookie = cookieHeaders(response.headers["set-cookie"]);
});

afterAll(async () => {
  await context.close();
});

describe("Dukcapil admin API", () => {
  it("requires the session cookie and keeps public boundaries closed", async () => {
    expect((await request(server()).get("/api/admin/dashboard/summary")).status).toBe(401);
    expect((await request(server()).get("/api/services")).status).toBe(404);
    expect(
      (await request(server()).get("/api/services/birth_certificate/requirements")).status,
    ).toBe(404);
    expect((await request(server()).post("/api/public/status").send({})).status).toBe(404);
    expect(
      (await request(server()).get("/api/officer/applications").set("X-Officer-Token", "secret"))
        .status,
    ).toBe(404);
  });

  it("summarises, lists, masks, and returns an authorised detail", async () => {
    const created = await createApplication("admin-dukcapil-1");
    const summary = await request(server())
      .get("/api/admin/dashboard/summary")
      .set("Cookie", cookie);
    expect(summary.status).toBe(200);
    expect(summary.body).toEqual({
      total: 1,
      queued: 1,
      under_review: 0,
      approved: 0,
      rejected: 0,
    });

    const listing = await request(server())
      .get("/api/admin/applications")
      .query({ service_code: "birth_certificate", search: created.body.ticket_number })
      .set("Cookie", cookie);
    expect(listing.status).toBe(200);
    expect(listing.body.total).toBe(1);
    const item = listing.body.items[0];
    expect(item.ticket_number).toBe(created.body.ticket_number);
    expect(item.applicant).toBe("S***");
    expect(item.payload).toBeUndefined();
    expect(item.events).toBeUndefined();

    const detail = await request(server())
      .get(`/api/admin/applications/${created.body.ticket_number}`)
      .set("Cookie", cookie);
    expect(detail.status).toBe(200);
    expect(detail.body.payload.nik).toBe("3507010203040506");
    expect(detail.body.documents[0].filename).toBe("surat-lahir.pdf");
    expect(detail.text).not.toContain("storage_key");
    expect(detail.body.admin_context.username).toBe("admin-test");
  });

  it("records the deciding admin and rejects stale transitions", async () => {
    const created = await createApplication("admin-dukcapil-2");
    const review = await request(server())
      .post(`/api/admin/applications/${created.body.ticket_number}/decision`)
      .set("Cookie", cookie)
      .set("Origin", ADMIN_ORIGIN)
      .send({ status: "under_review", reason: "Berkas sedang diperiksa" });
    expect(review.status).toBe(200);
    const reviewEvent = review.body.events.find(
      (event: { status: string }) => event.status === "under_review",
    );
    expect(reviewEvent.actor_admin_id).toBeTruthy();

    const rejected = await request(server())
      .post(`/api/admin/applications/${created.body.ticket_number}/decision`)
      .set("Cookie", cookie)
      .set("Origin", ADMIN_ORIGIN)
      .send({ status: "rejected", reason: "Berkas belum lengkap" });
    expect(rejected.status).toBe(200);
    expect(rejected.body.status).toBe("rejected");

    const stale = await request(server())
      .post(`/api/admin/applications/${created.body.ticket_number}/decision`)
      .set("Cookie", cookie)
      .set("Origin", ADMIN_ORIGIN)
      .send({ status: "approved", reason: "Tidak boleh berubah" });
    expect(stale.status).toBe(409);

    const detail = await request(server())
      .get(`/api/admin/applications/${created.body.ticket_number}`)
      .set("Cookie", cookie);
    const actorIds = detail.body.events
      .filter((event: { status: string }) => event.status !== "submitted")
      .map((event: { actor_admin_id: string }) => event.actor_admin_id);
    expect(actorIds).toHaveLength(2);
    expect(actorIds.every(Boolean)).toBe(true);
    const reasons = detail.body.events.map((event: { reason: string }) => event.reason);
    expect(reasons).toContain("Berkas sedang diperiksa");
    expect(reasons).toContain("Berkas belum lengkap");
  });

  it("requires a reason and a trusted origin for decisions", async () => {
    const created = await createApplication("admin-dukcapil-3");
    const empty = await request(server())
      .post(`/api/admin/applications/${created.body.ticket_number}/decision`)
      .set("Cookie", cookie)
      .set("Origin", ADMIN_ORIGIN)
      .send({ status: "under_review", reason: "  " });
    expect(empty.status).toBe(422);

    const foreign = await request(server())
      .post(`/api/admin/applications/${created.body.ticket_number}/decision`)
      .set("Cookie", cookie)
      .set("Origin", "https://evil.example")
      .send({ status: "under_review", reason: "Berkas diperiksa" });
    expect(foreign.status).toBe(403);

    const missing = await request(server())
      .post(`/api/admin/applications/${created.body.ticket_number}/decision`)
      .set("Cookie", cookie)
      .send({ status: "under_review", reason: "Berkas diperiksa" });
    expect(missing.status).toBe(403);
  });

  it("serves stored document bytes only to an authenticated admin", async () => {
    const { body, rawByFilename } = requestWithDocumentContent();
    const created = await createApplication("admin-dukcapil-download", body);

    expect(
      (await request(server()).get(`/api/admin/applications/${created.body.ticket_number}`)).status,
    ).toBe(401);

    const detail = await request(server())
      .get(`/api/admin/applications/${created.body.ticket_number}`)
      .set("Cookie", cookie);
    const document = detail.body.documents.find(
      (item: { filename: string }) => item.filename === "surat-lahir.pdf",
    );
    expect(document.document_id).toBeTruthy();
    expect(document.data).toBeUndefined();
    expect(document.storage_key).toBeUndefined();

    const downloaded = await request(server())
      .get(
        `/api/admin/applications/${created.body.ticket_number}/documents/${String(
          document.document_id,
        )}`,
      )
      .set("Cookie", cookie);
    expect(downloaded.status).toBe(200);
    expect(downloaded.headers["content-type"]).toContain("application/pdf");
    expect(downloaded.body).toEqual(rawByFilename["surat-lahir.pdf"]);

    expect(
      (
        await request(server())
          .get(`/api/admin/applications/${created.body.ticket_number}/documents/not-a-document`)
          .set("Cookie", cookie)
      ).status,
    ).toBe(404);
  });
});
