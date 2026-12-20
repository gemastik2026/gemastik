import { describe, expect, it, vi } from "vitest";
import { instantiate, requiredValue } from "../helpers/runtime";
import { McpService } from "../../src/mcp/mcp.service";

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: "00000000-0000-4000-8000-000000000001",
    connection_id: "00000000-0000-4000-8000-000000000002",
    connection_name: "MCP PPID",
    connection_owner_scope: "institution",
    connection_institution_id: "00000000-0000-4000-8000-000000000003",
    institution_slug: "ppid",
    institution_name: "PPID",
    institution_status: "active",
    connection_status: "healthy",
    discovery_revision: 4,
    published_revision: 4,
    uri: "skill://ppid/informasi/SKILL.md",
    name: "informasi",
    description: "Panduan informasi",
    digest: "digest-4",
    revision: 4,
    is_active: true,
    resource_count: 1,
    updated_at: new Date("2026-12-11T00:00:00.000Z"),
    ...overrides,
  };
}

function serviceFor(rows: unknown[]) {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const dataSource = {
    query: vi.fn((sql: string, params: unknown[] = []) =>
      Promise.resolve().then(() => {
        calls.push({ sql, params });
        if (/^select count\(\*\)/.test(sql.trim())) return [{ count: rows.length }];
        return rows;
      }),
    ),
  };
  const configService = {
    getOrThrow: () => ({ MCP_CREDENTIAL_KEY_BASE64: Buffer.alloc(32).toString("base64") }),
  };
  const service = instantiate(McpService, [dataSource, configService]);
  return { service, calls, dataSource };
}

describe("MCP skill catalogue reads", () => {
  it("lists brief metadata inside the institution scope without selecting instructions", async () => {
    const { service, calls } = serviceFor([row()]);
    const result = await service.catalog("00000000-0000-4000-8000-000000000003", {
      search: "informasi",
    });

    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({
      id: "00000000-0000-4000-8000-000000000001",
      connectionName: "MCP PPID",
      revision: 4,
      isActive: true,
    });
    const listCall = calls.find((call) => call.sql.includes("from public.mcp_skills s"));
    expect(listCall?.sql).toContain("c.owner_scope = 'institution'");
    expect(listCall?.sql).not.toContain("s.instructions");
    expect(listCall?.params[0]).toBe("00000000-0000-4000-8000-000000000003");
  });

  it("applies the platform owner filter when no institution session is present", async () => {
    const { service, calls } = serviceFor([row({ connection_owner_scope: "platform" })]);
    await service.catalog(null, { owner: "platform", status: "all" });

    const listCall = calls.find((call) => call.sql.includes("from public.mcp_skills s"));
    expect(listCall?.sql).toContain("c.owner_scope = 'platform'");
    expect(listCall?.sql).not.toContain("s.is_active = true");
  });

  it("loads instructions and references only on detail", async () => {
    const { service } = serviceFor([
      row({
        instructions: "# Panduan",
        resources: [
          {
            uri: "skill://ppid/informasi/references/alur.md",
            path: "references/alur.md",
            mimeType: "text/markdown",
            byteSize: 12,
            content: "Isi referensi",
          },
        ],
      }),
    ]);

    const detail = await service.catalogEntry(
      "00000000-0000-4000-8000-000000000003",
      "00000000-0000-4000-8000-000000000001",
    );
    expect(detail.instructions).toBe("# Panduan");
    expect(detail.resources).toEqual([
      {
        path: "references/alur.md",
        uri: "skill://ppid/informasi/references/alur.md",
        mimeType: "text/markdown",
        byteSize: 12,
        content: "Isi referensi",
      },
    ]);
  });

  it("does not reveal a skill outside the institution scope", async () => {
    const { service } = serviceFor([]);
    await expect(
      service.catalogEntry(
        "00000000-0000-4000-8000-000000000099",
        "00000000-0000-4000-8000-000000000001",
      ),
    ).rejects.toMatchObject({ status: 404, code: "MCP_SKILL_NOT_FOUND" });
  });
});

describe("MCP connection ownership", () => {
  const actorId = "00000000-0000-4000-8000-000000000010";
  const dukcapilId = "00000000-0000-4000-8000-000000000003";
  const dpmptspId = "00000000-0000-4000-8000-000000000004";
  const connectionId = "00000000-0000-4000-8000-000000000002";

  it("rejects testing a connection owned by another institution", async () => {
    const { service, dataSource } = serviceFor([]);

    await expect(
      service.testConnection({ actorId, institutionId: dukcapilId, connectionId }),
    ).rejects.toMatchObject({ status: 404, code: "MCP_CONNECTION_NOT_FOUND" });
    expect(dataSource.query).toHaveBeenCalledTimes(1);
    const [sql, params] = requiredValue(dataSource.query.mock.calls[0]);
    expect(typeof sql).toBe("string");
    expect(params).toEqual([connectionId, dukcapilId]);
  });

  it("rejects discovery and skill activation before contacting a foreign connection", async () => {
    const { service } = serviceFor([]);

    await expect(
      service.discover({ actorId, institutionId: dukcapilId, connectionId }),
    ).rejects.toMatchObject({ status: 404, code: "MCP_CONNECTION_NOT_FOUND" });
    await expect(
      service.setSkillActive({
        actorId,
        institutionId: dpmptspId,
        connectionId,
        skillId: "00000000-0000-4000-8000-000000000020",
        isActive: false,
      }),
    ).rejects.toMatchObject({ status: 404, code: "MCP_CONNECTION_NOT_FOUND" });
  });

  it("keeps the institution filter in the managed connection query", async () => {
    const { service, dataSource } = serviceFor([]);

    await expect(service.detail(dukcapilId, connectionId)).rejects.toMatchObject({
      status: 404,
      code: "MCP_CONNECTION_NOT_FOUND",
    });
    const [lookupSql, lookupParams] = requiredValue(dataSource.query.mock.calls[0]);
    expect(lookupSql).toContain("c.institution_id = $2");
    expect(lookupSql).toContain("c.owner_scope = 'institution'");
    expect(lookupParams).toEqual([connectionId, dukcapilId]);
  });

  it("maps endpoint identity unique violations to 409 without changing name conflicts", () => {
    const { service } = serviceFor([]);
    const mutationError: unknown = Reflect.get(service, "mutationError");
    if (typeof mutationError !== "function") throw new Error("mutationError tidak tersedia");
    const mapError = (error: unknown): unknown => {
      const result: unknown = Reflect.apply(mutationError, service, [error]);
      return result;
    };

    expect(
      mapError({
        code: "23505",
        constraint: "mcp_connections_endpoint_identity_key",
        message:
          'duplicate key value violates unique constraint "mcp_connections_endpoint_identity_key"',
      }),
    ).toMatchObject({ status: 409, code: "MCP_ENDPOINT_ALREADY_REGISTERED" });
    expect(
      mapError({
        code: "23505",
        message: "MCP_ENDPOINT_ALREADY_REGISTERED",
      }),
    ).toMatchObject({ status: 409, code: "MCP_ENDPOINT_ALREADY_REGISTERED" });
    expect(
      mapError({
        code: "23505",
        constraint: "mcp_connections_institution_name_key",
        message:
          'duplicate key value violates unique constraint "mcp_connections_institution_name_key"',
      }),
    ).toMatchObject({ status: 409, code: "MCP_CONNECTION_NAME_CONFLICT" });
  });

  it("rejects publish and withdraw in a mismatched workspace before the mutation RPC", async () => {
    for (const published of [true, false]) {
      const { service, dataSource } = serviceFor([]);
      await expect(
        service.setPublication({
          actorId,
          institutionId: dpmptspId,
          connectionId,
          published,
          expectedDiscoveryRevision: 1,
          expectedPublishedRevision: 1,
        }),
      ).rejects.toMatchObject({ status: 404, code: "MCP_CONNECTION_NOT_FOUND" });
      expect(dataSource.query).toHaveBeenCalledTimes(1);
      expect(dataSource.query.mock.calls[0]?.[0]).toContain("c.institution_id = $2");
      expect(dataSource.query.mock.calls[0]?.[1]).toEqual([connectionId, dpmptspId]);
    }
  });
});
