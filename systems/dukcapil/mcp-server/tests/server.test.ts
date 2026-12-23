import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/client";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  DUKCAPIL_CONFIG,
  createInstitutionMcpServer,
  type InstitutionClient,
} from "../src/institution/server.js";

const contractSource: unknown = JSON.parse(
  readFileSync(join(process.cwd(), "..", "contracts", "contract.json"), "utf8"),
);
const contract = z
  .object({
    version: z.string(),
    institution: z.string(),
    services: z.array(z.string()),
    toolNames: z.array(z.string()),
  })
  .parse(contractSource);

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
    { code: "birth_certificate", name: "Akta Kelahiran" },
    { code: "e_ktp", name: "KTP-el" },
    { code: "migration", name: "Pindah Datang Penduduk" },
  ]);
  const getRequirements = vi
    .fn<InstitutionClient["getRequirements"]>()
    .mockResolvedValue({ service_code: "birth_certificate", fields: [], documents: [] });
  const validate = vi
    .fn<InstitutionClient["validate"]>()
    .mockResolvedValue({ valid: true, missing_fields: [], missing_documents: [], issues: [] });
  const submit = vi
    .fn<InstitutionClient["submit"]>()
    .mockResolvedValue({ status: "submitted", ticket_number: "DUK-2026-0001" });
  const status = vi.fn<InstitutionClient["status"]>().mockResolvedValue({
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
  const server = createInstitutionMcpServer(client, DUKCAPIL_CONFIG);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const mcpClient = new Client({ name: "dukcapil-server-test", version: "1.0.0" });
  await server.connect(serverTransport);
  await mcpClient.connect(clientTransport);
  return { server, mcpClient };
}

describe("Dukcapil MCP contract", () => {
  it("publishes the nine qualified tools with schemas and metadata", async () => {
    const { server, mcpClient } = await connected(mockClient().client);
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
    const { client, mocks } = mockClient();
    const { server, mcpClient } = await connected(client);
    try {
      const services = await mcpClient.callTool({ name: "dukcapil.list_services", arguments: {} });
      const structured = z.object({ data: z.array(z.unknown()) }).parse(services.structuredContent);
      expect(structured.data).toHaveLength(3);
      await mcpClient.callTool({
        name: "dukcapil.get_requirements",
        arguments: { service_code: "birth_certificate" },
      });
      await mcpClient.callTool({
        name: "dukcapil.get_application_status",
        arguments: { nik: "1234567890123456", page: 2, page_size: 5 },
      });
      expect(mocks.listServices).toHaveBeenCalledTimes(1);
      expect(mocks.getRequirements.mock.calls).toHaveLength(1);
      const getRequirementsCall = requiredValue(mocks.getRequirements.mock.calls[0]);
      expect(getRequirementsCall[0]).toBe("birth_certificate");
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
      missing_fields: ["nama_lengkap"],
      missing_documents: [],
      issues: ["nama_lengkap wajib diisi"],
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
      expect(mocks.validate).toHaveBeenCalledTimes(1);
      const result = await mcpClient.callTool({
        name: "dukcapil.submit_birth_certificate",
        arguments: {
          payload: { nik: "1234567890123456" },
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
          idempotency_key: "00000000-0000-4000-8000-000000000002",
        },
      });
      expect(result.isError).not.toBe(true);
      expect(mocks.validate.mock.calls).toHaveLength(1);
      const validateCall = requiredValue(mocks.validate.mock.calls[0]);
      expect(validateCall[0]).toBe("e_ktp");
      const validateDraft = recordOf(validateCall[1]);
      recordOf(validateDraft["payload"]);
      expect(validateDraft["idempotency_key"]).toBeUndefined();
      expect(validateCall[2]).toBeInstanceOf(AbortSignal);
      expect(mocks.submit.mock.calls).toHaveLength(1);
      const submitCall = requiredValue(mocks.submit.mock.calls[0]);
      expect(submitCall[0]).toBe("e_ktp");
      const submitDraft = recordOf(submitCall[1]);
      recordOf(submitDraft["payload"]);
      expect(submitDraft["idempotency_key"]).toBeUndefined();
      const documents = arrayOf(submitDraft["documents"]);
      expect(documents).toHaveLength(1);
      const document = recordOf(documents[0]);
      expect(document["data"]).toBe("AQI=");
      expect(typeof document["sha256"]).toBe("string");
      expect(submitCall[2]).toBe("00000000-0000-4000-8000-000000000002");
      expect(submitCall[3]).toBeInstanceOf(AbortSignal);
      const structured = z
        .object({ data: z.object({ ticket_number: z.string() }) })
        .parse(result.structuredContent);
      expect(structured.data.ticket_number).toBe("DUK-2026-0001");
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
        name: "dukcapil.submit_e_ktp",
        arguments: {
          payload: { nik: "1234567890123456", nama_lengkap: "Budi Santoso" },
          documents: [
            { field_key: "kk", filename: "kk.pdf", mime_type: "application/pdf", size_bytes: 3 },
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
