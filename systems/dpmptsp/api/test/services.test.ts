import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  INTEGRATION,
  arrayOf,
  bodyOf,
  closeTestApp,
  createTestApp,
  firstRecord,
  recordArrayOf,
  textOf,
  type TestContext,
} from "./helpers";

describe("DPMPTSP service catalog", () => {
  let context: TestContext;

  beforeEach(async () => {
    context = await createTestApp();
  });

  afterEach(async () => {
    await closeTestApp(context);
  });

  it("lists the three MVP services in stable order", async () => {
    const response = await context.agent.get("/integration/v1/services").set(INTEGRATION);
    expect(response.status).toBe(200);
    expect(recordArrayOf(response.body).map((item) => item["code"])).toEqual([
      "research_clearance",
      "advertisement_permit",
      "health_worker_permit",
    ]);
    const firstService = firstRecord(response.body);
    expect(firstService["fields"]).toBeUndefined();
    expect(firstService["documents"]).toBeUndefined();
  });

  it("validates research fields and documents", async () => {
    const response = await context.agent
      .post("/integration/v1/research_clearance/validate")
      .set(INTEGRATION)
      .send({ payload: { applicant_name: "Kampus Bojonegoro" }, documents: [] });
    expect(response.status).toBe(200);
    const body = bodyOf(response);
    expect(body["valid"]).toBe(false);
    expect(body["missing_fields"]).toContain("project_title");
    expect(body["missing_documents"]).toContain("research_letter");
  });

  it("rejects unsupported advertisement file formats", async () => {
    const response = await context.agent
      .post("/integration/v1/advertisement_permit/validate")
      .set(INTEGRATION)
      .send({
        payload: { applicant_name: "Usaha Sari", placement: "Jl. Veteran" },
        documents: [
          {
            field_key: "design",
            filename: "desain.exe",
            mime_type: "application/octet-stream",
            size_bytes: 1200,
          },
        ],
      });
    expect(response.status).toBe(200);
    const body = bodyOf(response);
    expect(body["valid"]).toBe(false);
    expect(arrayOf(body["issues"]).some((issue) => textOf(issue).includes("design"))).toBe(true);
  });

  it("keeps the health worker external handoff explicit", async () => {
    const response = await context.agent
      .get("/integration/v1/services/health_worker_permit/requirements")
      .set(INTEGRATION);
    expect(response.status).toBe(200);
    const body = bodyOf(response);
    expect(body["external_handoff"]).toBe(true);
    expect(body["handoff_message"]).toContain("OSS");
  });

  it("returns a 404 detail for unknown services", async () => {
    const response = await context.agent
      .get("/integration/v1/services/unknown/requirements")
      .set(INTEGRATION);
    expect(response.status).toBe(404);
    expect(response.body).toEqual({ detail: "Layanan tidak ditemukan" });
    const submission = await context.agent
      .post("/integration/v1/unknown")
      .set({ ...INTEGRATION, "Idempotency-Key": "unknown-service-0001" })
      .send({ payload: {}, documents: [] });
    expect(submission.status).toBe(404);
  });
});
