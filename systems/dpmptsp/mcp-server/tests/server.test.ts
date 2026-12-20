import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/client";
import { describe, expect, it, vi } from "vitest";
import {
  DPMPTSP_CONFIG,
  createInstitutionMcpServer,
  type InstitutionClient,
} from "../src/institution/server";

function mockClient(overrides: Partial<InstitutionClient> = {}): InstitutionClient {
  return {
    ready: vi.fn().mockResolvedValue(true),
    reconcile: vi.fn().mockResolvedValue({ found: false, status: "unknown", ticket_number: null }),
    listServices: vi.fn().mockResolvedValue([
      { code: "research_clearance", name: "Rekomendasi Penelitian" },
      { code: "advertisement_permit", name: "Izin Reklame" },
      { code: "health_worker_permit", name: "Izin Tenaga Kesehatan" },
    ]),
    getRequirements: vi
      .fn()
      .mockResolvedValue({ service_code: "research_clearance", fields: [], documents: [] }),
    validate: vi
      .fn()
      .mockResolvedValue({ valid: true, missing_fields: [], missing_documents: [], issues: [] }),
    submit: vi.fn().mockResolvedValue({ status: "submitted", ticket_number: "DPM-2026-0001" }),
    status: vi.fn().mockResolvedValue({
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
    }),
    ...overrides,
  };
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
    const { server, mcpClient } = await connected(mockClient());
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
    const client = mockClient();
    const { server, mcpClient } = await connected(client);
    try {
      const services = await mcpClient.callTool({ name: "dpmptsp.list_services", arguments: {} });
      expect((services.structuredContent as { data: unknown[] }).data).toHaveLength(3);
      await mcpClient.callTool({
        name: "dpmptsp.get_requirements",
        arguments: { service_code: "research_clearance" },
      });
      await mcpClient.callTool({
        name: "dpmptsp.get_application_status",
        arguments: { nik: "1234567890123456", page: 2, page_size: 5 },
      });
      expect(client.listServices).toHaveBeenCalledTimes(1);
      expect(client.getRequirements).toHaveBeenCalledWith(
        "research_clearance",
        expect.any(AbortSignal) as unknown,
      );
      expect(client.status).toHaveBeenCalledWith(
        { nik: "1234567890123456", page: 2, page_size: 5 },
        expect.any(AbortSignal) as unknown,
      );
    } finally {
      await mcpClient.close();
      await server.close();
    }
  });

  it("always validates before submitting and blocks an invalid mutation", async () => {
    const client = mockClient({
      validate: vi.fn().mockResolvedValue({
        valid: false,
        missing_fields: ["nomor_izin"],
        missing_documents: [],
        issues: [],
      }),
    });
    const { server, mcpClient } = await connected(client);
    try {
      const partial = await mcpClient.callTool({
        name: "dpmptsp.validate_advertisement_permit",
        arguments: { payload: { applicant_name: "Budi" }, documents: [] },
      });
      expect(partial.isError).not.toBe(true);
      expect(client.validate).toHaveBeenCalledTimes(1);
      const result = await mcpClient.callTool({
        name: "dpmptsp.submit_advertisement_permit",
        arguments: {
          payload: { applicant_name: "Budi" },
          documents: [],
          idempotency_key: "123e4567-e89b-12d3-a456-426614174000",
        },
      });
      expect(result.isError).toBe(true);
      expect(client.submit).not.toHaveBeenCalled();
    } finally {
      await mcpClient.close();
      await server.close();
    }
  });

  it("submits only after successful validation and passes idempotency", async () => {
    const client = mockClient();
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
          idempotency_key: "123e4567-e89b-12d3-a456-426614174000",
        },
      });
      expect(result.isError).not.toBe(true);
      expect(client.validate).toHaveBeenCalledWith(
        "research_clearance",
        expect.objectContaining({ payload: expect.any(Object) as unknown }),
        expect.any(AbortSignal) as unknown,
      );
      expect(client.validate).not.toHaveBeenCalledWith(
        "research_clearance",
        expect.objectContaining({ idempotency_key: expect.any(String) as unknown }),
        expect.any(AbortSignal) as unknown,
      );
      expect(client.submit).toHaveBeenCalledWith(
        "research_clearance",
        expect.objectContaining({
          payload: expect.any(Object) as unknown,
          documents: expect.arrayContaining([
            expect.objectContaining({ data: "AQI=", sha256: expect.any(String) as unknown }),
          ]),
        }),
        "123e4567-e89b-12d3-a456-426614174000",
        expect.any(AbortSignal) as unknown,
      );
      expect(client.submit).not.toHaveBeenCalledWith(
        "research_clearance",
        expect.objectContaining({ idempotency_key: expect.any(String) as unknown }),
        expect.any(String) as unknown,
        expect.any(AbortSignal) as unknown,
      );
      expect(
        (result.structuredContent as { data: { ticket_number: string } }).data.ticket_number,
      ).toBe("DPM-2026-0001");
    } finally {
      await mcpClient.close();
      await server.close();
    }
  });

  it("rejects submit documents without content before calling the institution API", async () => {
    const client = mockClient();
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
          idempotency_key: "223e4567-e89b-12d3-a456-426614174000",
        },
      });
      expect(result.isError).toBe(true);
      expect(client.submit).not.toHaveBeenCalled();
    } finally {
      await mcpClient.close();
      await server.close();
    }
  });
});
