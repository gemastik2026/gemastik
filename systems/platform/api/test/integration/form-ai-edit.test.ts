import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { DataSource } from "typeorm";
import type { ConfigService } from "@nestjs/config";
import { createDataSource } from "../../src/database/data-source";
import { FormDraftsService } from "../../src/conversations/agent/form-drafts.service";
import {
  readDocumentPolicy,
  readReviewMetadata,
  readStringMetadata,
} from "../../src/conversations/agent/service-contract";
import {
  FORM_META,
  formDefinitionForTool,
  readFormContract,
  type FormDefinition,
} from "../../src/conversations/agent/form-contract";
import type { AgentMcpConnection, AgentMcpTool } from "../../src/conversations/agent/agent-mcp";
import { recordOf } from "../../src/common/value";

const url = process.env["DATABASE_URL_TEST"];

type Scenario = {
  conversationId: string;
  draftId: string;
  binding: string;
  skillId: string;
  revisionId: string;
  connection: AgentMcpConnection;
  service: FormDraftsService;
};

describe.skipIf(!url)("AI form editing end to end", () => {
  let dataSource: DataSource;
  let agentId: string;
  let ppidRow: {
    name: string;
    input_schema: Record<string, unknown>;
    capability_metadata: Record<string, unknown>;
  };
  const conversationIds: string[] = [];
  const skillIds: string[] = [];
  const states = new Map<
    string,
    {
      active: {
        skillId: string;
        revisionId: string;
        connectionId: string | null;
        name: string;
        institution: string;
        revision: number | null;
        digest: string | null;
        activationVersion: number;
      };
      pendingOffer: null;
      activationVersion: number;
    }
  >();
  const entries = new Map<
    string,
    {
      skillId: string;
      revisionId: string;
      name: string;
      institutionName: string;
      tools: Array<{ connectionId: string; toolName: string; shared: boolean }>;
    }
  >();

  function configService(): ConfigService {
    const app = {
      GOV_AGENT_ATTACHMENT_KEY: Buffer.alloc(32).toString("base64"),
      GOV_AGENT_FORM_ENABLED: true,
      GOV_AGENT_FORM_AI_ENABLED: true,
      GOV_AGENT_MCP_APPS_ENABLED: true,
      MCP_CREDENTIAL_KEY_BASE64: Buffer.alloc(32).toString("base64"),
      OLLAMA_BASE_URL: "http://127.0.0.1:9",
      OLLAMA_MODEL: "test-model",
      OLLAMA_CONTEXT_LENGTH: 4_096,
    };
    return { getOrThrow: () => app } as unknown as ConfigService;
  }

  function toolFrom(input: {
    name: string;
    inputSchema: Record<string, unknown>;
    metadata: Record<string, unknown>;
    connectionId: string;
  }): AgentMcpTool {
    return {
      id: randomUUID(),
      connectionId: input.connectionId,
      connectionName: "Instansi Uji",
      name: input.name,
      description: "",
      inputSchema: input.inputSchema,
      capabilityMetadata: input.metadata,
      operationClass: "transaction",
      operationRole: "submission",
      platformOnly: false,
      reviewMetadata: readReviewMetadata(input.metadata),
      documentPolicy: readDocumentPolicy(input.metadata),
      validationTool: readStringMetadata(input.metadata, "gov.gemastik/validationTool"),
      reconcileTool: readStringMetadata(input.metadata, "gov.gemastik/reconcileTool"),
      formContract: readFormContract(input.metadata),
      formUiResource:
        typeof input.metadata["gov.gemastik/formUiResource"] === "string"
          ? input.metadata["gov.gemastik/formUiResource"]
          : null,
      mcpApp: null,
    };
  }

  function connectionWith(tool: AgentMcpTool): AgentMcpConnection {
    return {
      id: tool.connectionId,
      name: "Instansi Uji",
      protocolRevision: null,
      capabilities: {},
      tools: [tool],
      readOnlyTools: [],
      transactionTools: [tool],
      skills: [],
      secret: {
        id: tool.connectionId,
        endpoint: "http://127.0.0.1:1/mcp",
        referenceAdapter: false,
        authType: "none",
        encryptedCredential: null,
        credentialIv: null,
        credentialTag: null,
      },
    };
  }

  function serviceFor(connection: AgentMcpConnection, skillId: string): FormDraftsService {
    const mcp = {
      load: () => Promise.resolve([connection]),
      credentialKey: () => Buffer.alloc(32),
      call: () => Promise.resolve({}),
    };
    const skills = {
      loadEntry: () => Promise.resolve(entries.get(skillId) ?? null),
    };
    const services = {
      loadState: (conversationId: string) => Promise.resolve(states.get(conversationId) ?? null),
    };
    return new FormDraftsService(
      dataSource,
      {} as never,
      mcp as never,
      skills as never,
      services as never,
      {} as never,
      configService(),
    );
  }

  async function createScenario(input: {
    tool: AgentMcpTool;
    contractMetadata: Record<string, unknown>;
    definition?: FormDefinition | undefined;
    aiEnabled?: boolean | undefined;
    mcpAppsEnabled?: boolean | undefined;
  }): Promise<Scenario> {
    const conversationId = randomUUID();
    const skillId = randomUUID();
    const revisionId = randomUUID();
    const binding = createHash("sha256").update(`ai-form-${randomUUID()}`).digest("hex");
    await dataSource.query(
      `insert into public.agent_conversations
         (id, binding_hash, agent_id, public_state, expires_at)
       values ($1, $2, $3, 'active', now() + interval '1 day')`,
      [conversationId, binding, agentId],
    );
    const definition =
      input.definition ??
      formDefinitionForTool({
        toolName: input.tool.name,
        inputSchema: input.tool.inputSchema,
        documentPolicy: input.tool.documentPolicy,
        review: input.tool.reviewMetadata,
        contract: input.tool.formContract,
        uiResource: "ui://test/form.html",
      });
    if (!definition) throw new Error("scenario definition could not be built");
    const draft = await dataSource.query<Array<{ id: string }>>(
      `insert into public.agent_form_drafts (
         conversation_id, binding_hash, skill_id, skill_revision_id, connection_id,
         activation_version, operation, form_metadata, definition, expires_at
       ) values ($1, $2, $3, $4, null, 1, $5, $6::jsonb, $7::jsonb, now() + interval '1 day')
       returning id`,
      [
        conversationId,
        binding,
        skillId,
        revisionId,
        input.tool.name,
        JSON.stringify(input.contractMetadata),
        JSON.stringify(definition),
      ],
    );
    const draftId = requiredValue(draft[0]).id;
    await dataSource.query(
      `insert into public.agent_service_form_settings
         (skill_id, forms_enabled, ai_enabled, mcp_apps_enabled)
       values ($1, true, $2, $3)
       on conflict (skill_id) do update set
         forms_enabled = true, ai_enabled = excluded.ai_enabled,
         mcp_apps_enabled = excluded.mcp_apps_enabled, updated_at = now()`,
      [skillId, input.aiEnabled ?? true, input.mcpAppsEnabled ?? true],
    );
    conversationIds.push(conversationId);
    skillIds.push(skillId);
    await dataSource.query(
      `insert into public.agent_service_sessions (
         conversation_id, active_skill_id, active_revision_id, active_connection_id,
         active_skill_name, active_institution_name, active_skill_revision,
         active_digest, activation_version
       ) values ($1, $2, $3, null, 'Layanan Uji', 'Instansi Uji', 1, null, 1)
       on conflict (conversation_id) do update set
         active_skill_id = excluded.active_skill_id,
         active_revision_id = excluded.active_revision_id,
         active_connection_id = excluded.active_connection_id,
         active_skill_name = excluded.active_skill_name,
         active_institution_name = excluded.active_institution_name,
         active_skill_revision = excluded.active_skill_revision,
         active_digest = excluded.active_digest,
         activation_version = 1,
         updated_at = now()`,
      [conversationId, skillId, revisionId],
    );
    states.set(conversationId, {
      active: {
        skillId,
        revisionId,
        connectionId: null,
        name: "Layanan Uji",
        institution: "Instansi Uji",
        revision: 1,
        digest: null,
        activationVersion: 1,
      },
      pendingOffer: null,
      activationVersion: 1,
    });
    entries.set(skillId, {
      skillId,
      revisionId,
      name: "Layanan Uji",
      institutionName: "Instansi Uji",
      tools: [{ connectionId: input.tool.connectionId, toolName: input.tool.name, shared: true }],
    });
    return {
      conversationId,
      draftId,
      binding,
      skillId,
      revisionId,
      connection: connectionWith(input.tool),
      service: serviceFor(connectionWith(input.tool), skillId),
    };
  }

  beforeAll(async () => {
    dataSource = createDataSource({ url: url ?? "" });
    await dataSource.initialize();
    const agents = await dataSource.query<Array<{ id: string }>>(
      `select id from public.agents order by created_at limit 1`,
    );
    if (!agents[0]) throw new Error("AI form tests need an agent row");
    agentId = agents[0].id;
    const ppid = await dataSource.query<(typeof ppidRow)[]>(
      `select t.name, t.input_schema, t.capability_metadata
         from public.mcp_tools t
        where t.name = 'ppid.create_information_request' and t.is_active
        order by t.discovery_revision desc limit 1`,
    );
    if (!ppid[0]) throw new Error("PPID create tool not found");
    ppidRow = ppid[0];
  });

  afterAll(async () => {
    if (!dataSource || !dataSource.isInitialized) return;
    if (conversationIds.length > 0) {
      await dataSource
        .query(`delete from public.agent_conversations where id = any($1::uuid[])`, [
          conversationIds,
        ])
        .catch(() => undefined);
    }
    if (skillIds.length > 0) {
      await dataSource
        .query(`delete from public.agent_service_form_settings where skill_id = any($1::uuid[])`, [
          skillIds,
        ])
        .catch(() => undefined);
    }
    await dataSource.destroy();
  });

  it("saves valid PPID fields per column while rejecting an invalid option and hiding the secret", async () => {
    const connectionId = randomUUID();
    const tool = toolFrom({
      name: ppidRow.name,
      inputSchema: ppidRow.input_schema,
      metadata: ppidRow.capability_metadata,
      connectionId,
    });
    const scenario = await createScenario({
      tool,
      contractMetadata: ppidRow.capability_metadata,
    });
    const result = await scenario.service.patchAi({
      conversationId: scenario.conversationId,
      bindingHash: scenario.binding,
      draftId: scenario.draftId,
      baseRevision: 1,
      changes: [
        { fieldKey: "rincian_informasi", value: "Data anggaran jalan tahun 2025." },
        { fieldKey: "tujuan_penggunaan", value: "Untuk keperluan administrasi." },
        { fieldKey: "nik", value: "3520010101010001" },
        { fieldKey: "cara_memperoleh", value: "bukan_pilihan" },
      ],
    });
    expect(result.savedFields.sort()).toEqual(["nik", "rincian_informasi", "tujuan_penggunaan"]);
    expect(result.rejected).toEqual([
      expect.objectContaining({ fieldKey: "cara_memperoleh", code: "FORM_FIELD_INVALID" }),
    ]);
    expect(JSON.stringify(result)).not.toContain("3520010101010001");
    const state = await scenario.service.formState({
      conversationId: scenario.conversationId,
      bindingHash: scenario.binding,
      draftId: scenario.draftId,
    });
    expect(state).not.toBeNull();
    expect(state?.["values"]).toMatchObject({
      rincian_informasi: "Data anggaran jalan tahun 2025.",
      tujuan_penggunaan: "Untuk keperluan administrasi.",
    });
    expect(state?.["values"]).not.toHaveProperty("nik");
    expect(JSON.stringify(state?.["values"])).not.toContain("3520010101010001");
    const nik = (
      state?.["fields"] as Array<{ path: string; secret: boolean; writeAllowed: boolean }>
    ).find((field) => field.path === "nik");
    expect(nik).toMatchObject({ secret: true, writeAllowed: true });
  });

  it("handles mixed controls per column, manual aiWritable fields, readOnly, and legacy defaults", async () => {
    const connectionId = randomUUID();
    const metadata = differentContractMetadata();
    const schema = differentContractSchema();
    const tool = toolFrom({
      name: "uji.submit_form",
      inputSchema: schema,
      metadata,
      connectionId,
    });
    const baseDefinition = formDefinitionForTool({
      toolName: tool.name,
      inputSchema: schema,
      documentPolicy: {},
      review: null,
      contract: tool.formContract,
      uiResource: "ui://test/form.html",
    });
    if (!baseDefinition) throw new Error("mixed contract definition missing");
    const legacyDefinition = {
      ...baseDefinition,
      fields: baseDefinition.fields.map((field) =>
        field.path === "ringkasan"
          ? (() => {
              const copy = { ...field };
              delete (copy as { aiWritable?: boolean | undefined }).aiWritable;
              return copy;
            })()
          : field,
      ),
    };
    const scenario = await createScenario({
      tool,
      contractMetadata: metadata,
      definition: legacyDefinition,
    });
    const result = await scenario.service.patchAi({
      conversationId: scenario.conversationId,
      bindingHash: scenario.binding,
      draftId: scenario.draftId,
      baseRevision: 1,
      changes: [
        { fieldKey: "judul", value: "Permohonan uji" },
        { fieldKey: "ringkasan", value: "Ringkasan yang sah." },
        { fieldKey: "kategori", value: "a" },
        { fieldKey: "kategori_invalid", value: "z" },
        { fieldKey: "jumlah", value: 12 },
        { fieldKey: "jumlah_invalid", value: "bukan angka" },
        { fieldKey: "tanggal", value: "2026-12-12" },
        { fieldKey: "tanggal_invalid", value: "31/12/2026" },
        { fieldKey: "setuju", value: true },
        { fieldKey: "nik_pemohon", value: "3520010101010001" },
        { fieldKey: "email", value: "warga@example.test" },
        { fieldKey: "kode", value: "X" },
      ],
    });
    expect(result.savedFields.sort()).toEqual([
      "judul",
      "jumlah",
      "kategori",
      "nik_pemohon",
      "ringkasan",
      "setuju",
      "tanggal",
    ]);
    expect(result.rejected.map((entry) => entry.fieldKey).sort()).toEqual([
      "email",
      "jumlah_invalid",
      "kategori_invalid",
      "kode",
      "tanggal_invalid",
    ]);
    expect(result.rejected.find((entry) => entry.fieldKey === "email")?.code).toBe(
      "FORM_FIELD_AI_NOT_WRITABLE",
    );
    expect(result.rejected.find((entry) => entry.fieldKey === "kode")?.code).toBe(
      "FORM_FIELD_READ_ONLY",
    );

    const state = await scenario.service.formState({
      conversationId: scenario.conversationId,
      bindingHash: scenario.binding,
      draftId: scenario.draftId,
    });
    expect(state?.["values"]).toMatchObject({
      judul: "Permohonan uji",
      ringkasan: "Ringkasan yang sah.",
      kategori: "a",
      jumlah: 12,
      tanggal: "2026-12-12",
      setuju: true,
    });
    expect(state?.["values"]).not.toHaveProperty("nik_pemohon");
    expect(state?.["values"]).not.toHaveProperty("email");
    const fields = state?.["fields"] as Array<{
      path: string;
      aiWritable: boolean;
      readOnly: boolean;
      writeAllowed: boolean;
    }>;
    expect(fields.find((field) => field.path === "email")).toMatchObject({
      aiWritable: false,
      writeAllowed: false,
    });
    expect(fields.find((field) => field.path === "kode")).toMatchObject({
      readOnly: true,
      writeAllowed: false,
    });
    expect(fields.find((field) => field.path === "ringkasan")).toMatchObject({
      aiWritable: true,
      writeAllowed: true,
    });

    const manual = await scenario.service.patch({
      conversationId: scenario.conversationId,
      bindingHash: scenario.binding,
      draftId: scenario.draftId,
      baseRevision: result.revision,
      changeId: randomUUID(),
      changes: [{ fieldKey: "email", value: "manual@example.test" }],
      documents: [],
    });
    expect(recordOf(manual["values"])["email"]).toBe("manual@example.test");
    await expect(
      scenario.service.patch({
        conversationId: scenario.conversationId,
        bindingHash: scenario.binding,
        draftId: scenario.draftId,
        baseRevision: manual["revision"] as number,
        changeId: randomUUID(),
        changes: [{ fieldKey: "kode", value: "Y" }],
        documents: [],
      }),
    ).rejects.toMatchObject({ code: "FORM_FIELD_READ_ONLY" });
  });

  it("uses updated metadata while a draft is open", async () => {
    const connectionId = randomUUID();
    const metadata = differentContractMetadata();
    const formMeta = metadata[FORM_META] as {
      fields: Array<{ path: string; aiWritable?: boolean | undefined }>;
    };
    formMeta.fields = formMeta.fields.map((field) =>
      field.path === "email" ? { ...field, aiWritable: true } : field,
    );
    const tool = toolFrom({
      name: "uji.metadata_change",
      inputSchema: differentContractSchema(),
      metadata,
      connectionId,
    });
    const scenario = await createScenario({
      tool,
      contractMetadata: metadata,
    });
    const first = await scenario.service.patchAi({
      conversationId: scenario.conversationId,
      bindingHash: scenario.binding,
      draftId: scenario.draftId,
      baseRevision: 1,
      changes: [{ fieldKey: "email", value: "first@example.test" }],
    });
    expect(first.savedFields).toEqual(["email"]);

    const contract = tool.formContract;
    if (!contract) throw new Error("contract missing");
    contract.fields = contract.fields.map((field) =>
      field.path === "email" ? { ...field, aiWritable: false } : field,
    );
    const second = await scenario.service.patchAi({
      conversationId: scenario.conversationId,
      bindingHash: scenario.binding,
      draftId: scenario.draftId,
      baseRevision: first.revision,
      changes: [{ fieldKey: "email", value: "second@example.test" }],
    });
    expect(second.savedFields).toEqual([]);
    expect(second.rejected[0]).toMatchObject({
      fieldKey: "email",
      code: "FORM_FIELD_AI_NOT_WRITABLE",
    });
    const state = await scenario.service.formState({
      conversationId: scenario.conversationId,
      bindingHash: scenario.binding,
      draftId: scenario.draftId,
    });
    expect(state?.["values"]).toMatchObject({ email: "first@example.test" });
  });

  it("rejects every AI change when the service AI switch is off", async () => {
    const connectionId = randomUUID();
    const metadata = differentContractMetadata();
    const tool = toolFrom({
      name: "uji.ai_off",
      inputSchema: differentContractSchema(),
      metadata,
      connectionId,
    });
    const scenario = await createScenario({
      tool,
      contractMetadata: metadata,
      aiEnabled: false,
    });
    const result = await scenario.service.patchAi({
      conversationId: scenario.conversationId,
      bindingHash: scenario.binding,
      draftId: scenario.draftId,
      baseRevision: 1,
      changes: [{ fieldKey: "judul", value: "Tidak boleh tersimpan" }],
    });
    expect(result.savedFields).toEqual([]);
    expect(result.rejected[0]).toMatchObject({
      fieldKey: "judul",
      code: "FORM_AI_DISABLED",
    });
    const state = await scenario.service.formState({
      conversationId: scenario.conversationId,
      bindingHash: scenario.binding,
      draftId: scenario.draftId,
    });
    expect(state?.["aiHelp"]).toBe(false);
    expect(
      (state?.["fields"] as Array<{ path: string; writeAllowed: boolean }>).every(
        (field) => !field.writeAllowed,
      ),
    ).toBe(true);
    expect(state?.["values"]).toEqual({});
  });
});

function differentContractMetadata(): Record<string, unknown> {
  return {
    [FORM_META]: {
      schemaVersion: 1,
      aiHelp: true,
      groups: [{ id: "detail", label: "Detail" }],
      fields: [
        { path: "judul", group: "detail", label: "Judul", control: "text" },
        { path: "ringkasan", group: "detail", label: "Ringkasan", control: "textarea" },
        { path: "kategori", group: "detail", label: "Kategori", control: "select" },
        { path: "kategori_invalid", group: "detail", label: "Kategori lain", control: "select" },
        { path: "jumlah", group: "detail", label: "Jumlah", control: "number" },
        { path: "jumlah_invalid", group: "detail", label: "Jumlah lain", control: "number" },
        { path: "tanggal", group: "detail", label: "Tanggal", control: "date" },
        { path: "tanggal_invalid", group: "detail", label: "Tanggal lain", control: "date" },
        { path: "setuju", group: "detail", label: "Setuju", control: "checkbox" },
        {
          path: "nik_pemohon",
          group: "detail",
          label: "NIK pemohon",
          control: "text",
          secret: true,
        },
        {
          path: "email",
          group: "detail",
          label: "Email",
          control: "email",
          aiWritable: false,
        },
        {
          path: "kode",
          group: "detail",
          label: "Kode",
          control: "text",
          readOnly: true,
        },
      ],
    },
    "gov.gemastik/operationRole": "submission",
    "gov.gemastik/validationTool": "uji.validate",
    "gov.gemastik/formUiResource": "ui://test/form.html",
  };
}

function differentContractSchema(): Record<string, unknown> {
  return {
    type: "object",
    properties: {
      judul: { type: "string", maxLength: 120 },
      ringkasan: { type: "string", maxLength: 2_000 },
      kategori: { type: "string", enum: ["a", "b"] },
      kategori_invalid: { type: "string", enum: ["a", "b"] },
      jumlah: { type: "number" },
      jumlah_invalid: { type: "number" },
      tanggal: { type: "string" },
      tanggal_invalid: { type: "string" },
      setuju: { type: "boolean" },
      nik_pemohon: { type: "string", maxLength: 16 },
      email: { type: "string", maxLength: 120 },
      kode: { type: "string", maxLength: 10 },
    },
    required: ["judul", "kategori", "setuju"],
  };
}

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}
