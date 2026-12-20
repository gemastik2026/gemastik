import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/client";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  DUKCAPIL_CONFIG,
  createInstitutionMcpServer,
  type InstitutionClient,
} from "../src/institution/server.js";

interface ContractManifest {
  version: string;
  institution: string;
  services: string[];
  toolNames: string[];
}

const contract = JSON.parse(
  readFileSync(join(process.cwd(), "..", "contracts", "contract.json"), "utf8"),
) as ContractManifest;

function mockClient(overrides: Partial<InstitutionClient> = {}): InstitutionClient {
  return {
    ready: vi.fn().mockResolvedValue(true),
    reconcile: vi.fn().mockResolvedValue({ found: false, status: "unknown", ticket_number: null }),
    listServices: vi.fn().mockResolvedValue([
      { code: "birth_certificate", name: "Akta Kelahiran" },
      { code: "e_ktp", name: "KTP-el" },
      { code: "migration", name: "Pindah Datang Penduduk" },
    ]),
    getRequirements: vi
      .fn()
      .mockResolvedValue({ service_code: "birth_certificate", fields: [], documents: [] }),
    validate: vi
      .fn()
      .mockResolvedValue({ valid: true, missing_fields: [], missing_documents: [], issues: [] }),
    submit: vi.fn().mockResolvedValue({ status: "submitted", ticket_number: "DUK-2026-0001" }),
    status: vi.fn().mockResolvedValue({
      items: [
        {
          ticket_number: "DUK-2026-0001",
          service_code: "birth_certificate",
          status: "under_review",
          submitted_at: "2026-08-14T00:00:00Z",
          updated_at: "2026-08-14T00:00:00Z",
        },
      ],
      page: 1,
      page_size: 5,
      total_items: 1,
      total_pages: 1,
    }),
    ...overrides,
  };
}

async function connected(client: InstitutionClient) {
  const server = createInstitutionMcpServer(client, DUKCAPIL_CONFIG);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const mcpClient = new Client({ name: "dukcapil-server-test", version: "1.0.0" });
  await server.connect(serverTransport);
  await mcpClient.connect(clientTransport);
  return { server, mcpClient };
}

describe("Dukcapil MCP contract", () => {
  it("publishes the nine qualified tools with schemas and metadata", async () => {
    const { server, mcpClient } = await connected(mockClient());
    try {
      const listed = await mcpClient.listTools();
      expect(listed.tools.map((tool) => tool.name).sort()).toEqual(
        contract.toolNames.slice().sort(),
      );
      expect(contract.institution).toBe("dukcapil");
      expect(contract.services).toEqual(["birth_certificate", "e_ktp", "migration"]);
      expect(listed.tools.every((tool) => tool.outputSchema)).toBe(true);
      const submit = listed.tools.find((tool) => tool.name === "dukcapil.submit_birth_certificate");
      expect(submit?.annotations?.readOnlyHint).toBe(false);
      expect(submit?._meta?.["gov.gemastik/validationTool"]).toBe(
        "dukcapil.validate_birth_certificate",
      );
      expect(submit?._meta?.["gov.gemastik/documentPolicy"]).toBeDefined();
      expect(submit?._meta?.["gov.gemastik/serviceCode"]).toBe("birth_certificate");
      expect(submit?._meta?.["gov.gemastik/operationRole"]).toBe("submission");
      const validate = listed.tools.find(
        (tool) => tool.name === "dukcapil.validate_birth_certificate",
      );
      expect(validate?._meta?.["gov.gemastik/serviceCode"]).toBe("birth_certificate");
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
      const services = await mcpClient.callTool({ name: "dukcapil.list_services", arguments: {} });
      expect((services.structuredContent as { data: unknown[] }).data).toHaveLength(3);
      await mcpClient.callTool({
        name: "dukcapil.get_requirements",
        arguments: { service_code: "birth_certificate" },
      });
      await mcpClient.callTool({
        name: "dukcapil.get_application_status",
        arguments: { nik: "1234567890123456", page: 2, page_size: 5 },
      });
      expect(client.listServices).toHaveBeenCalledTimes(1);
      expect(client.getRequirements).toHaveBeenCalledWith(
        "birth_certificate",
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
        missing_fields: ["nama_lengkap"],
        missing_documents: [],
        issues: ["nama_lengkap wajib diisi"],
      }),
    });
    const { server, mcpClient } = await connected(client);
    try {
      const partial = await mcpClient.callTool({
        name: "dukcapil.validate_birth_certificate",
        arguments: {
          payload: { nik: "1234567890123456" },
          documents: [],
        },
      });
      expect(partial.isError).not.toBe(true);
      expect(client.validate).toHaveBeenCalledTimes(1);
      const result = await mcpClient.callTool({
        name: "dukcapil.submit_birth_certificate",
        arguments: {
          payload: { nik: "1234567890123456" },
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
        name: "dukcapil.submit_e_ktp",
        arguments: {
          payload: {
            full_name: "Budi Santoso",
            nik: "1234567890123456",
            family_card_number: "1234567890123457",
            address: "Jalan Veteran 8, Bojonegoro",
            reason: "new",
          },
          documents: [
            {
              field_key: "family_card",
              filename: "kk.pdf",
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
        "e_ktp",
        expect.objectContaining({ payload: expect.any(Object) as unknown }),
        expect.any(AbortSignal) as unknown,
      );
      expect(client.validate).not.toHaveBeenCalledWith(
        "e_ktp",
        expect.objectContaining({ idempotency_key: expect.any(String) as unknown }),
        expect.any(AbortSignal) as unknown,
      );
      expect(client.submit).toHaveBeenCalledWith(
        "e_ktp",
        expect.objectContaining({
          payload: expect.any(Object) as unknown,
          documents: [
            expect.objectContaining({ data: "AQI=", sha256: expect.any(String) as unknown }),
          ],
        }),
        "123e4567-e89b-12d3-a456-426614174000",
        expect.any(AbortSignal) as unknown,
      );
      expect(client.submit).not.toHaveBeenCalledWith(
        "e_ktp",
        expect.objectContaining({ idempotency_key: expect.any(String) as unknown }),
        expect.any(String) as unknown,
        expect.any(AbortSignal) as unknown,
      );
      expect(
        (result.structuredContent as { data: { ticket_number: string } }).data.ticket_number,
      ).toBe("DUK-2026-0001");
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
        name: "dukcapil.submit_e_ktp",
        arguments: {
          payload: { nik: "1234567890123456", nama_lengkap: "Budi Santoso" },
          documents: [
            { field_key: "kk", filename: "kk.pdf", mime_type: "application/pdf", size_bytes: 3 },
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
