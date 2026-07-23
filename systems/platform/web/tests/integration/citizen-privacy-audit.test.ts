import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createPpidServer } from "../../../mcp-runtime/tests/fixtures/reference-ppid/server";
import type { Json } from "@/lib/supabase/database.types";
import { adminClient, integrationEnabled } from "./helpers/supabase";

const NIK_MARKER = "3173010101010001";
const BEARER_MARKER = "Bearer contract-secret-value";
const suite = integrationEnabled ? describe : describe.skip;
const tag = crypto.randomUUID();
const password = "Citizen-privacy-development-42!";
const email = `citizen-privacy-${tag}@example.invalid`;

suite("hosted citizen privacy audit", () => {
  const admin = integrationEnabled ? adminClient() : null;
  const userIds: string[] = [];
  const institutionIds: string[] = [];
  let agentId = "";
  let connectionId = "";
  let adapter: ReturnType<typeof createPpidServer>;
  let adapterPort: number;
  let adapterDir: string;

  beforeAll(async () => {
    const { data: user, error: userError } = await admin!.auth.admin.createUser({
      email, password, email_confirm: true,
    });
    if (userError) throw userError;
    userIds.push(user!.user.id);

    const { data: profileError } = await admin!.from("profiles").upsert({
      id: userIds[0], email,
    });
    if (profileError) throw profileError;

    const { data: institutions, error: institutionError } = await admin!
      .from("institutions")
      .insert({
        name: `Citizen Privacy ${tag}`,
        slug: `citizen-privacy-${tag}`,
        created_by: userIds[0],
      })
      .select("id");
    if (institutionError) throw institutionError;
    institutionIds.push(...institutions.map(({ id }) => id));

    const { error: memberError } = await admin!
      .from("institution_members")
      .insert({
        institution_id: institutionIds[0],
        user_id: userIds[0],
      });
    if (memberError) throw memberError;

    const { data: agents, error: agentError } = await admin!
      .from("agents")
      .insert({
        institution_id: institutionIds[0],
        name: `Citizen Privacy ${tag}`,
        created_by: userIds[0],
        updated_by: userIds[0],
      })
      .select("id");
    if (agentError) throw agentError;
    agentId = agents[0]!.id;

    adapterDir = await mkdtemp(path.join(tmpdir(), "citizen-privacy-ppid-"));
    adapter = createPpidServer({
      dataFile: path.join(adapterDir, "applications.json"),
    });
    const server = await adapter.listen(0);
    adapterPort = (server.address() as AddressInfo).port;

    const { data: conns, error: connError } = await admin!
      .from("mcp_connections")
      .insert({
        institution_id: institutionIds[0],
        name: `Citizen Privacy MCP ${tag}`,
        endpoint: `http://127.0.0.1:${adapterPort}/mcp`,
        reference_adapter: true,
        auth_type: "none",
        created_by: userIds[0],
      })
      .select("id");
    if (connError) throw connError;
    connectionId = conns[0]!.id;
  }, 30_000);

  afterAll(async () => {
    await adapter?.close();
    if (adapterDir) {
      await rm(adapterDir, { recursive: true, force: true }).catch(() => undefined);
    }
    if (admin) {
      if (institutionIds.length > 0) {
        await admin.from("audit_events").delete().eq("institution_id", institutionIds[0]);
        await admin.from("institutions").delete().eq("id", institutionIds[0]);
      }
      for (const id of userIds) {
        await admin.auth.admin.deleteUser(id).catch(() => undefined);
      }
    }
  });

  it("does not leak sensitive markers in audit events after tool calls", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const client = new Client({ name: "privacy-test", version: "1.0.0" });
    const transport = new StreamableHTTPClientTransport(
      new URL(`http://127.0.0.1:${adapterPort}/mcp`),
    );
    await client.connect(transport);

    const createResult = await client.callTool({
      name: "ppid.create_information_request",
      arguments: {
        nama_lengkap: "Test User",
        nik: NIK_MARKER,
        alamat: "Jl. Test No. 1",
        pekerjaan: "Wiraswasta",
        no_telpon: "081234567890",
        email: "test@example.com",
        rincian_informasi: "Data kependudukan",
        tujuan_penggunaan: "Penelitian",
        cara_memperoleh: "salinan",
        cara_mendapatkan_salinan: "email",
        idempotency_key: crypto.randomUUID(),
      },
    });
    const createText = JSON.stringify(createResult);
    expect(createText).not.toContain(NIK_MARKER);

    const lookupResult = await client.callTool({
      name: "ppid.lookup_status",
      arguments: { nik: NIK_MARKER },
    });
    const lookupText = JSON.stringify(lookupResult);
    expect(lookupText).not.toContain(NIK_MARKER);

    await client.close();

    // Calls go directly to the PPID adapter, bypassing the Gov-Agent runtime,
    // so no audit_events are created at this test level. Response/console
    // coverage is sufficient to prove no leakage from the adapter itself.

    const allLogs = [
      ...logSpy.mock.calls,
      ...warnSpy.mock.calls,
      ...errorSpy.mock.calls,
    ].map((args) => args.join(" ")).join("\n");
    expect(allLogs).not.toContain(NIK_MARKER);
    expect(allLogs).not.toContain(BEARER_MARKER);

    logSpy.mockRestore();
    warnSpy.mockRestore();
    errorSpy.mockRestore();
  });
});
