import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/client";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  DPMPTSP_CONFIG,
  createInstitutionMcpServer,
  type InstitutionClient,
} from "../src/institution/server";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function recordOf(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new Error("Nilai bukan objek");
  return value;
}

function arrayOf(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new Error("Nilai bukan array");
  return value;
}

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}

function mockClient() {
  const ready = vi.fn<InstitutionClient["ready"]>().mockResolvedValue(true);
  const reconcile = vi
    .fn<InstitutionClient["reconcile"]>()
    .mockResolvedValue({ found: false, status: "unknown", ticket_number: null });
  const listServices = vi.fn<InstitutionClient["listServices"]>().mockResolvedValue([
    { code: "research_clearance", name: "Rekomendasi Penelitian" },
    { code: "advertisement_permit", name: "Izin Reklame" },
    { code: "health_worker_permit", name: "Izin Tenaga Kesehatan" },
  ]);
  const getRequirements = vi
    .fn<InstitutionClient["getRequirements"]>()
    .mockResolvedValue({ service_code: "research_clearance", fields: [], documents: [] });
  const validate = vi
    .fn<InstitutionClient["validate"]>()
    .mockResolvedValue({ valid: true, missing_fields: [], missing_documents: [], issues: [] });
  const submit = vi
    .fn<InstitutionClient["submit"]>()
    .mockResolvedValue({ status: "submitted", ticket_number: "DPM-2026-0001" });
  const status = vi.fn<InstitutionClient["status"]>().mockResolvedValue({
    items: [
      {
        ticket_number: "DPM-2026-0001",
        service_code: "research_clearance",
        status: "under_review",
        submitted_at: "2026-08-14T00:00:00Z",
        updated_at: "2026-08-14T00:00:00Z",
      },
    ],
    page: 1,
    page_size: 1,
    total_items: 1,
    total_pages: 1,
  });
  const client: InstitutionClient = {
    ready,
    reconcile,
    listServices,
    getRequirements,
    validate,
    submit,
    status,
  };
  const mocks = { ready, reconcile, listServices, getRequirements, validate, submit, status };
  return { client, mocks };
}

async function connected(client: InstitutionClient) {
  const server = createInstitutionMcpServer(client, DPMPTSP_CONFIG);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const mcpClient = new Client({ name: "dpmptsp-server-test", version: "1.0.0" });
  await server.connect(serverTransport);
  await mcpClient.connect(clientTransport);
  return { server, mcpClient };
}

describe("DPMPTSP MCP contract", () => {
  it("publishes the nine qualified tools with schemas and metadata", async () => {
    const { server, mcpClient } = await connected(mockClient().client);
    try {
      const listed = await mcpClient.listTools();
      expect(listed.tools.map((tool) => tool.name).sort()).toEqual([
        "dpmptsp.get_application_status",
        "dpmptsp.get_requirements",
        "dpmptsp.list_services",
        "dpmptsp.open_advertisement_permit",
        "dpmptsp.open_health_worker_permit",
        "dpmptsp.open_research_clearance",
        "dpmptsp.open_status",
        "dpmptsp.reconcile_advertisement_permit",
        "dpmptsp.reconcile_health_worker_permit",
        "dpmptsp.reconcile_research_clearance",
        "dpmptsp.submit_advertisement_permit",
        "dpmptsp.submit_health_worker_permit",
        "dpmptsp.submit_research_clearance",
        "dpmptsp.validate_advertisement_permit",
        "dpmptsp.validate_health_worker_permit",
        "dpmptsp.validate_research_clearance",
      ]);
      expect(listed.tools.every((tool) => tool.outputSchema)).toBe(true);
      const submit = listed.tools.find(
        (tool) => tool.name === "dpmptsp.submit_health_worker_permit",
      );
      expect(submit?.annotations?.readOnlyHint).toBe(false);
      expect(submit?._meta?.["gov.gemastik/validationTool"]).toBe(
        "dpmptsp.validate_health_worker_permit",
      );
      expect(submit?._meta?.["gov.gemastik/serviceCode"]).toBe("health_worker_permit");
      expect(submit?._meta?.["gov.gemastik/operationRole"]).toBe("submission");
      const validate = listed.tools.find(
        (tool) => tool.name === "dpmptsp.validate_health_worker_permit",
      );
      expect(validate?._meta?.["gov.gemastik/serviceCode"]).toBe("health_worker_permit");
      expect(validate?._meta?.["gov.gemastik/operationRole"]).toBe("validation");
    } finally {
      await mcpClient.close();
      await server.close();
    }
  });

  it("delegates catalog, requirements, and status reads to the institution API", async () => {
    const { client, mocks } = mockClient();
    const { server, mcpClient } = await connected(client);
    try {
      const services = await mcpClient.callTool({
        name: "dpmptsp.list_services",
        arguments: {},
      });
      const structured = z.object({ data: z.array(z.unknown()) }).parse(services.structuredContent);
      expect(structured.data).toHaveLength(3);
      await mcpClient.callTool({
        name: "dpmptsp.get_requirements",
        arguments: { service_code: "research_clearance" },
      });
      await mcpClient.callTool({
        name: "dpmptsp.get_application_status",
        arguments: { nik: "1234567890123456", page: 2, page_size: 5 },
      });
      expect(mocks.listServices).toHaveBeenCalledTimes(1);
      expect(mocks.getRequirements.mock.calls).toHaveLength(1);
      const getRequirementsCall = requiredValue(mocks.getRequirements.mock.calls[0]);
      expect(getRequirementsCall[0]).toBe("research_clearance");
      expect(getRequirementsCall[1]).toBeInstanceOf(AbortSignal);
      expect(mocks.status.mock.calls).toHaveLength(1);
      const statusCall = requiredValue(mocks.status.mock.calls[0]);
      expect(statusCall[0]).toEqual({ nik: "1234567890123456", page: 2, page_size: 5 });
      expect(statusCall[1]).toBeInstanceOf(AbortSignal);
    } finally {
      await mcpClient.close();
      await server.close();
    }
  });

  it("always validates before submitting and blocks an invalid mutation", async () => {
    const { client, mocks } = mockClient();
    mocks.validate.mockResolvedValue({
      valid: false,
      missing_fields: ["nomor_izin"],
      missing_documents: [],
      issues: [],
    });
    const { server, mcpClient } = await connected(client);
    try {
      const partial = await mcpClient.callTool({
        name: "dpmptsp.validate_advertisement_permit",
        arguments: { payload: { applicant_name: "Budi" }, documents: [] },
      });
      expect(partial.isError).not.toBe(true);
      expect(mocks.validate).toHaveBeenCalledTimes(1);
      const result = await mcpClient.callTool({
        name: "dpmptsp.submit_advertisement_permit",
        arguments: {
          payload: { applicant_name: "Budi" },
          documents: [],
          idempotency_key: "00000000-0000-4000-8000-000000000002",
        },
      });
      expect(result.isError).toBe(true);
      expect(mocks.submit).not.toHaveBeenCalled();
    } finally {
      await mcpClient.close();
      await server.close();
    }
  });

  it("submits only after successful validation and passes idempotency", async () => {
    const { client, mocks } = mockClient();
    const { server, mcpClient } = await connected(client);
    try {
      const result = await mcpClient.callTool({
        name: "dpmptsp.submit_research_clearance",
        arguments: {
          payload: {
            applicant_name: "Budi Santoso",
            applicant_type: "individual",
            project_title: "Pelayanan publik",
            location: "Bojonegoro",
            start_date: "2026-01-10",
            end_date: "2026-02-10",
          },
          documents: [
            {
              field_key: "research_letter",
              filename: "surat.pdf",
              mime_type: "application/pdf",
              size_bytes: 2,
              data: "AQI=",
              sha256: "a12871fee210fb8619291eaea194581cbd2531e4b23759d225f6806923f63222",
            },
            {
              field_key: "proposal",
              filename: "proposal.pdf",
              mime_type: "application/pdf",
              size_bytes: 2,
              data: "AQI=",
              sha256: "a12871fee210fb8619291eaea194581cbd2531e4b23759d225f6806923f63222",
            },
          ],
          idempotency_key: "00000000-0000-4000-8000-000000000002",
        },
      });
      expect(result.isError).not.toBe(true);
      expect(mocks.validate.mock.calls).toHaveLength(1);
      const validateCall = requiredValue(mocks.validate.mock.calls[0]);
      expect(validateCall[0]).toBe("research_clearance");
      const validateDraft = recordOf(validateCall[1]);
      recordOf(validateDraft["payload"]);
      expect(validateDraft["idempotency_key"]).toBeUndefined();
      expect(validateCall[2]).toBeInstanceOf(AbortSignal);
      expect(mocks.submit.mock.calls).toHaveLength(1);
      const submitCall = requiredValue(mocks.submit.mock.calls[0]);
      expect(submitCall[0]).toBe("research_clearance");
      const submitDraft = recordOf(submitCall[1]);
      recordOf(submitDraft["payload"]);
      expect(submitDraft["idempotency_key"]).toBeUndefined();
      const documents = arrayOf(submitDraft["documents"]);
      expect(documents).toHaveLength(2);
      expect(
        documents
          .map(recordOf)
          .some((item) => item["data"] === "AQI=" && typeof item["sha256"] === "string"),
      ).toBe(true);
      expect(submitCall[2]).toBe("00000000-0000-4000-8000-000000000002");
      expect(submitCall[3]).toBeInstanceOf(AbortSignal);
      const structured = z
        .object({ data: z.object({ ticket_number: z.string() }) })
        .parse(result.structuredContent);
      expect(structured.data.ticket_number).toBe("DPM-2026-0001");
    } finally {
      await mcpClient.close();
      await server.close();
    }
  });

  it("rejects submit documents without content before calling the institution API", async () => {
    const { client, mocks } = mockClient();
    const { server, mcpClient } = await connected(client);
    try {
      const result = await mcpClient.callTool({
        name: "dpmptsp.submit_research_clearance",
        arguments: {
          payload: {
            applicant_name: "Budi Santoso",
            applicant_type: "individual",
            project_title: "Pelayanan publik",
            location: "Bojonegoro",
            start_date: "2026-01-10",
            end_date: "2026-02-10",
          },
          documents: [
            {
              field_key: "research_letter",
              filename: "surat.pdf",
              mime_type: "application/pdf",
              size_bytes: 2,
              data: "AQI=",
              sha256: "a12871fee210fb8619291eaea194581cbd2531e4b23759d225f6806923f63222",
            },
            {
              field_key: "proposal",
              filename: "proposal.pdf",
              mime_type: "application/pdf",
              size_bytes: 3,
            },
          ],
          idempotency_key: "00000000-0000-4000-8000-000000000004",
        },
      });
      expect(result.isError).toBe(true);
      expect(mocks.submit).not.toHaveBeenCalled();
    } finally {
      await mcpClient.close();
      await server.close();
    }
  });
});
