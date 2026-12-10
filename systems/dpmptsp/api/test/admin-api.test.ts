import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  INTEGRATION,
  ORIGIN,
  closeTestApp,
  createTestApp,
  login,
  requestWithDocumentContent,
  validResearchRequest,
  type TestContext,
} from "./helpers";

async function createApplication(
  context: TestContext,
  idempotencyKey = "admin-dpmptsp-0001",
  requestBody: object = validResearchRequest(),
) {
  return context.agent
    .post("/integration/v1/research_clearance")
    .set({ ...INTEGRATION, "Idempotency-Key": idempotencyKey })
    .send(requestBody);
}

describe("DPMPTSP admin API", () => {
  let context: TestContext;

  beforeEach(async () => {
    context = await createTestApp();
  });

  afterEach(async () => {
    await closeTestApp(context);
  });

  it("protects admin routes and keeps old public routes at 404", async () => {
    expect((await context.agent.get("/api/admin/dashboard/summary")).status).toBe(401);
    expect((await context.agent.get("/api/services")).status).toBe(404);
    expect((await context.agent.get("/api/services/research_clearance/requirements")).status).toBe(
      404,
    );
    expect((await context.agent.post("/api/public/status").send({})).status).toBe(404);
    expect(
      (
        await context.agent
          .get("/api/officer/applications")
          .set("X-Officer-Token", "officer-secret")
      ).status,
    ).toBe(404);
    expect((await context.agent.get("/integration/v1/services").set(INTEGRATION)).status).toBe(200);
  });

  it("returns summary, masked list, and an authorized detail", async () => {
    const created = await createApplication(context);
    const admin = await login(context.agent);
    const summary = await context.agent.get("/api/admin/dashboard/summary");
    expect(summary.status).toBe(200);
    expect(summary.body).toEqual({
      total: 1,
      queued: 1,
      under_review: 0,
      approved: 0,
      rejected: 0,
    });

    const listing = await context.agent
      .get("/api/admin/applications")
      .query({ service_code: "research_clearance", search: created.body.ticket_number });
    expect(listing.status).toBe(200);
    expect(listing.body.items[0].applicant).toBe("K***");
    expect(listing.body.items[0].events).toBeUndefined();
    expect(listing.body.items[0].payload).toBeUndefined();

    const detail = await context.agent.get(`/api/admin/applications/${created.body.ticket_number}`);
    expect(detail.status).toBe(200);
    expect(detail.body.payload.project_title).toBe("Pemetaan UMKM Desa");
    expect(detail.body.documents[0].filename).toBe("surat-penelitian.pdf");
    expect(detail.text).not.toContain('"url"');
    expect(detail.body.admin_context.username).toBe(admin.body.username);
    expect(detail.body.events[0].actor_admin_id).toBeNull();
  });

  it("records the decision actor in one transition and rejects stale transitions", async () => {
    const created = await createApplication(context, "admin-dpmptsp-0002");
    const admin = await login(context.agent);
    const review = await context.agent
      .post(`/api/admin/applications/${created.body.ticket_number}/decision`)
      .set(ORIGIN)
      .send({ status: "under_review", reason: "Pemeriksaan awal" });
    expect(review.status).toBe(200);
    expect(review.body.status).toBe("under_review");
    expect(review.body.events.at(-1).actor_admin_id).toBe(admin.body.id);
    expect(review.body.events.at(-1).reason).toBe("Pemeriksaan awal");

    const rejected = await context.agent
      .post(`/api/admin/applications/${created.body.ticket_number}/decision`)
      .set(ORIGIN)
      .send({ status: "rejected", reason: "Dokumen belum lengkap" });
    expect(rejected.status).toBe(200);
    expect(rejected.body.status).toBe("rejected");

    const stale = await context.agent
      .post(`/api/admin/applications/${created.body.ticket_number}/decision`)
      .set(ORIGIN)
      .send({ status: "approved", reason: "Tidak boleh berubah" });
    expect(stale.status).toBe(409);
    expect(stale.body.detail).toBe("Perubahan status tidak diperbolehkan");
  });

  it("requires the trusted origin and a non-empty decision reason", async () => {
    const created = await createApplication(context, "admin-dpmptsp-0003");
    await login(context.agent);
    const untrusted = await context.agent
      .post(`/api/admin/applications/${created.body.ticket_number}/decision`)
      .set("Origin", "https://evil.example")
      .send({ status: "under_review", reason: "Pemeriksaan awal" });
    expect(untrusted.status).toBe(403);

    const shortReason = await context.agent
      .post(`/api/admin/applications/${created.body.ticket_number}/decision`)
      .set(ORIGIN)
      .send({ status: "under_review", reason: "  a  " });
    expect(shortReason.status).toBe(422);
    expect(shortReason.body.detail).toEqual({ reason: "Alasan wajib diisi" });
  });

  it("downloads stored documents only with an admin session", async () => {
    const { requestBody, rawByFilename } = requestWithDocumentContent();
    const created = await createApplication(context, "admin-dpmptsp-download", requestBody);
    expect(
      (await context.agent.get(`/api/admin/applications/${created.body.ticket_number}`)).status,
    ).toBe(401);

    await login(context.agent);
    const detail = await context.agent.get(`/api/admin/applications/${created.body.ticket_number}`);
    const document = detail.body.documents.find(
      (item: { filename: string }) => item.filename === "surat-penelitian.pdf",
    );
    expect(document.document_id).toBeTruthy();
    expect(document.data).toBeUndefined();
    expect(document.storage_key).toBeUndefined();

    const downloaded = await context.agent.get(
      `/api/admin/applications/${created.body.ticket_number}/documents/${document.document_id}`,
    );
    expect(downloaded.status).toBe(200);
    expect(downloaded.headers["content-type"]).toContain("application/pdf");
    expect(downloaded.body.equals(rawByFilename["surat-penelitian.pdf"])).toBe(true);
    expect(
      (
        await context.agent.get(
          `/api/admin/applications/${created.body.ticket_number}/documents/not-a-document`,
        )
      ).status,
    ).toBe(404);
  });

  it("filters by status and respects pagination limits", async () => {
    await createApplication(context, "admin-filter-0001");
    await createApplication(context, "admin-filter-0002");
    await login(context.agent);
    const submitted = await context.agent
      .get("/api/admin/applications")
      .query({ status: "submitted", page: 1, page_size: 1 });
    expect(submitted.status).toBe(200);
    expect(submitted.body.total).toBe(2);
    expect(submitted.body.items).toHaveLength(1);
    expect(
      (await context.agent.get("/api/admin/applications").query({ page_size: 51 })).status,
    ).toBe(422);
  });
});
