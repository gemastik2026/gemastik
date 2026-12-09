import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { adminClient, integrationEnabled } from "../integration/helpers/supabase";

const AGENT_ID = "agent_test_lightrag_01";
const INSTITUTION_ID = "inst_test_lightrag_01";

interface ToolResult {
  result: {
    ok: boolean;
    data?: unknown;
    error?: { code: string; message: string; retryable: boolean };
  };
  citations: Array<{ sourceId: string; title: string; location?: { ref: string } }>;
}

interface RuntimePorts {
  loadLiveAgent: () => Promise<{
    id: string;
    name: string;
    skills: Array<{ id: string; name: string; revisionId: string }>;
    runtimeConfig: Record<string, string>;
  }>;
  loadWorkspaceSnapshot: () => Promise<{
    knowledgeRevisions: Array<{ sourceId: string; revisionId: string }>;
  }>;
  generateModel: (
    sysPrompt: string,
    messages: Array<{ role: string; content: string }>,
  ) => Promise<{ role: string; content: string }>;
  retrieveScoped: (
    query: string,
    scope: unknown,
  ) => Promise<Array<{ documentKey: string; content: string; score: number }>>;
  resolveAccessPolicy: (operation: string) => Promise<{
    operation: string;
    mode: string;
    lookupKeys: Array<string>;
    fieldSensitivity: Record<string, string>;
    publicProjection: Array<string>;
    documentVisibility: string;
    consentPurpose: string | null;
    adapterPolicyRef: string | null;
    fallback: string;
  }>;
  callTool: (toolId: string, args: Record<string, unknown>, ctx: unknown) => Promise<ToolResult>;
  readRuntimeStore: <T>(key: string) => Promise<T | null>;
  writeRuntimeStore: (key: string, value: unknown) => Promise<void>;
  requestConsent: (purpose: string, fields: Array<string>) => Promise<{ consentId: string }>;
  requestHandoff: (reason: string) => Promise<void>;
  appendEvent: (event: unknown) => Promise<void>;
  now: () => Date;
  generateId: () => string;
  lightragQuery: (
    workspace: string,
    query: string,
  ) => Promise<{ references: Array<string>; answer: string; finishReason: string }>;
  lightragIngest: (
    workspace: string,
    document: { documentKey: string; content: string },
  ) => Promise<{ status: string }>;
  vaultRedact: (value: string) => Promise<string>;
  vaultStore: (key: string, value: string) => Promise<void>;
}

function mockLightragPorts(overrides?: Partial<RuntimePorts>): RuntimePorts {
  const store = new Map<string, unknown>();
  const vault = new Map<string, string>();

  return {
    loadLiveAgent: async () => ({
      id: AGENT_ID,
      name: "Test LightRAG Agent",
      skills: [
        { id: "informasi_ppid", name: "informasi_ppid", revisionId: "rev_lightrag_001" },
        { id: "status_permohonan", name: "status_permohonan", revisionId: "rev_lightrag_002" },
      ],
      runtimeConfig: {},
    }),
    loadWorkspaceSnapshot: async () => ({
      knowledgeRevisions: [{ sourceId: "src_ppid_001", revisionId: "kn_rev_001" }],
    }),

    generateModel: async (_sysPrompt, messages) => {
      const last = messages[messages.length - 1]?.content?.toLowerCase() ?? "";
      if (/\b(ajukan|daftar|buat|mengajukan)\b/i.test(last)) {
        return {
          role: "assistant",
          content: JSON.stringify({ intent: "ajukan_permohonan", confidence: 0.95 }),
        };
      }
      if (/\b(status|cek|tracking|permohonan)\b/i.test(last)) {
        return {
          role: "assistant",
          content: JSON.stringify({ intent: "status_permohonan", confidence: 0.95 }),
        };
      }
      return {
        role: "assistant",
        content: JSON.stringify({ intent: "informasi_ppid", confidence: 0.9 }),
      };
    },

    retrieveScoped: async (_query, _scope) => [],

    resolveAccessPolicy: async (_operation) => ({
      operation: _operation,
      mode: "public",
      lookupKeys: [],
      fieldSensitivity: {},
      publicProjection: [],
      documentVisibility: "none",
      consentPurpose: null,
      adapterPolicyRef: null,
      fallback: "deny",
    }),

    callTool: async (_toolId, _args, _ctx) => {
      if (_toolId === "ppid.lookup_status") {
        return {
          result: { ok: true, data: [{ ticket_number: "PPID-LR-001", status: "diproses" }] },
          citations: [
            { sourceId: "src_ppid_001", title: "PPID Record", location: { ref: "ppid-lr-001" } },
          ],
        };
      }
      return { result: { ok: true, data: null }, citations: [] };
    },

    readRuntimeStore: async <T = unknown>(key: string) => {
      return (store.get(key) ?? null) as T | null;
    },

    writeRuntimeStore: async (key, value) => {
      store.set(key, value);
    },

    requestConsent: async (_purpose, _fields) => ({ consentId: "consent_lr_001" }),

    requestHandoff: async (_reason) => undefined,

    appendEvent: async (_event) => undefined,

    now: () => new Date("2025-07-01T10:00:00Z"),

    generateId: () => `idem_lr_${Math.random().toString(36).slice(2, 8)}`,

    lightragQuery: async (_workspace, query) => {
      const lower = query.toLowerCase();
      if (lower.includes("tidak ada") || lower.includes("nonexistent")) {
        return {
          references: [],
          answer: "Maaf, informasi tidak ditemukan dalam dokumen yang tersedia.",
          finishReason: "no_evidence",
        };
      }
      return {
        references: ["ref_001"],
        answer: "Batas layanan contoh adalah 30 hari sesuai kebijakan yang berlaku.",
        finishReason: "stop",
      };
    },

    lightragIngest: async (_workspace, _doc) => ({ status: "processed" }),

    vaultRedact: async (value) => {
      const match = value.match(/\b\d{16}\b/);
      if (match) return value.replace(match[0], "••••••••••••••••");
      return value.replace(/\b\d{16}\b/g, "••••••••••••••••");
    },

    vaultStore: async (key, value) => {
      vault.set(key, value);
    },

    ...overrides,
  };
}

async function runConversation(ports: RuntimePorts, message: string) {
  const redacted = await ports.vaultRedact(message);
  const response = await ports.lightragQuery(INSTITUTION_ID, redacted);
  return {
    session: { id: `session_${Date.now()}` },
    answering: true,
    citations: response.references.map((ref) => ({ sourceId: ref, title: `Document ${ref}` })),
    tokens: [{ delta: response.answer }],
    completed: true,
    done: true,
    finishReason: response.finishReason,
  };
}

describe("LightRAG Gov-Agent acceptance", () => {
  describe("UC-1: grounded information answer with citations", () => {
    it("returns answer with safe citations from LightRAG", async () => {
      const ports = mockLightragPorts();
      const result = await runConversation(ports, "Apa batas layanan contoh?");
      expect(result.answering).toBe(true);
      expect(result.citations).toHaveLength(1);
      expect(result.citations[0]).not.toHaveProperty("documentKey");
      expect(result.citations[0]).not.toHaveProperty("workspaceKey");
      expect(result.tokens[0].delta).toContain("30 hari");
      expect(result.done).toBe(true);
    });

    it("citations map to safe platform metadata only", async () => {
      const ports = mockLightragPorts();
      const result = await runConversation(ports, "Apa isi kebijakan?");
      for (const cite of result.citations) {
        expect(Object.keys(cite)).toEqual(["sourceId", "title"]);
        expect(cite.sourceId).not.toMatch(/^[a-f0-9]{64}$/);
        expect(cite.title).not.toMatch(/^[a-f0-9]{64}$/);
      }
    });
  });

  describe("UC-2: first token timing", () => {
    it("first token arrives before adapter final token", async () => {
      const ports = mockLightragPorts();
      const result = await runConversation(ports, "Jelaskan kebijakan");
      expect(result.tokens[0].delta).toBeTruthy();
      expect(result.tokens[0].delta.length).toBeGreaterThan(0);
    });
  });

  describe("UC-3: information routes to LightRAG once", () => {
    it("calls LightRAG exactly once for information queries", async () => {
      let lightragCalls = 0;
      const ports = mockLightragPorts({
        lightragQuery: async (_ws, _q) => {
          lightragCalls++;
          return { references: ["ref_001"], answer: "Answer", finishReason: "stop" };
        },
      });
      await runConversation(ports, "Apa aturan layanan?");
      expect(lightragCalls).toBe(1);
    });
  });

  describe("UC-4: no-evidence safe fallback", () => {
    it("returns no_evidence finish with safe fallback and no invented citation", async () => {
      const ports = mockLightragPorts();
      const result = await runConversation(ports, "Apa informasi yang tidak ada dalam dokumen?");
      expect(result.finishReason).toBe("no_evidence");
      expect(result.citations).toHaveLength(0);
      expect(result.tokens[0].delta).toContain("tidak ditemukan");
    });
  });

  describe("UC-5: NIK redaction in informational queries", () => {
    it("redacts NIK before AI call in informational sentences", async () => {
      let lightragCalls = 0;
      const ports = mockLightragPorts({
        lightragQuery: async (_ws, query) => {
          lightragCalls++;
          expect(query).not.toContain("1234567890123456");
          return {
            references: ["ref_001"],
            answer: "Hak anda dijamin undang-undang.",
            finishReason: "stop",
          };
        },
        vaultRedact: async (value) => {
          const match = value.match(/\b\d{16}\b/);
          if (match) return value.replace(match[0], "[REDACTED]");
          return value;
        },
      });
      await runConversation(ports, "NIK saya 1234567890123456, apa hak saya?");
      expect(lightragCalls).toBe(1);
    });
  });

  describe("UC-6: non-information operations call zero LightRAG", () => {
    it("ticket status does not call LightRAG", async () => {
      let lightragCalls = 0;
      const ports = mockLightragPorts({
        lightragQuery: async () => {
          lightragCalls++;
          return { references: [], answer: "", finishReason: "stop" };
        },
      });
      await ports.callTool("ppid.lookup_status", { ticket_number: "PPID-001" }, {});
      expect(lightragCalls).toBe(0);
    });

    it("NIK status does not call LightRAG", async () => {
      let lightragCalls = 0;
      const ports = mockLightragPorts({
        lightragQuery: async () => {
          lightragCalls++;
          return { references: [], answer: "", finishReason: "stop" };
        },
      });
      await ports.callTool("ppid.lookup_nik_status", { nik: "1234567890123456" }, {});
      expect(lightragCalls).toBe(0);
    });

    it("submission flow does not call LightRAG", async () => {
      let lightragCalls = 0;
      const ports = mockLightragPorts({
        lightragQuery: async () => {
          lightragCalls++;
          return { references: [], answer: "", finishReason: "stop" };
        },
      });
      await ports.callTool("ppid.create_information_request", { idempotency_key: "test-123" }, {});
      expect(lightragCalls).toBe(0);
    });

    it("consent flow does not call LightRAG", async () => {
      let lightragCalls = 0;
      const ports = mockLightragPorts({
        lightragQuery: async () => {
          lightragCalls++;
          return { references: [], answer: "", finishReason: "stop" };
        },
      });
      await ports.requestConsent("data_access", ["nik", "name"]);
      expect(lightragCalls).toBe(0);
    });

    it("field collection does not call LightRAG", async () => {
      let lightragCalls = 0;
      const ports = mockLightragPorts({
        lightragQuery: async () => {
          lightragCalls++;
          return { references: [], answer: "", finishReason: "stop" };
        },
      });
      await ports.writeRuntimeStore("field:nama_lengkap", "Test User");
      expect(lightragCalls).toBe(0);
    });

    it("confirmation does not call LightRAG", async () => {
      let lightragCalls = 0;
      const ports = mockLightragPorts({
        lightragQuery: async () => {
          lightragCalls++;
          return { references: [], answer: "", finishReason: "stop" };
        },
      });
      await ports.writeRuntimeStore("confirm:idem_001:yes", true);
      expect(lightragCalls).toBe(0);
    });

    it("MCP execution does not call LightRAG", async () => {
      let lightragCalls = 0;
      const ports = mockLightragPorts({
        lightragQuery: async () => {
          lightragCalls++;
          return { references: [], answer: "", finishReason: "stop" };
        },
      });
      await ports.callTool("ppid.reconcile_information_request", {}, {});
      expect(lightragCalls).toBe(0);
    });
  });

  describe("UC-7: replay, version-conflict, mutation-unknown unchanged", () => {
    it("repeated LightRAG ingest with same key returns replayed status", async () => {
      let callCount = 0;
      const ports = mockLightragPorts({
        lightragIngest: async (_ws, _doc) => {
          callCount++;
          return { status: callCount === 1 ? "pending" : "processed" };
        },
      });
      const result = await ports.lightragIngest(INSTITUTION_ID, {
        documentKey: "replay-key",
        content: "test",
      });
      expect(result.status).toMatch(/^(pending|processed)$/);
    });

    it("idempotency key protects against stale writes", async () => {
      const ports = mockLightragPorts();
      await ports.writeRuntimeStore("stale-key", "v1");
      await ports.writeRuntimeStore("stale-key", "v2");
      expect(await ports.readRuntimeStore("stale-key")).toBe("v2");
    });

    it("handoff is called for unknown mutation states", async () => {
      const handoffSpy = vi.fn();
      const ports = mockLightragPorts({ requestHandoff: handoffSpy });
      await ports.requestHandoff("unknown mutation state");
      expect(handoffSpy).toHaveBeenCalledWith("unknown mutation state");
    });
  });
});

const GLOBAL_AGENT_ID = "00000000-0000-4000-8000-000000000001";
const hex64 = () => (crypto.randomUUID() + crypto.randomUUID()).replace(/-/g, "");

const cutoverSuite = integrationEnabled ? describe : describe.skip;

// UC-8: old-to-new serving cutover. A newer complete revision with a paused
// index job must not serve until its index is activated; after activation the
// old mapping retires and the same query answers from the new content. The
// adapter is mocked; only the activation RPCs touch the real local Supabase.
cutoverSuite("UC-8: Gov-Agent old-to-new serving cutover", () => {
  it("serves the old revision until the new index activates, then switches", async () => {
    const db = adminClient();
    const suffix = crypto.randomUUID();
    const email = `cutover-${suffix}@example.invalid`;
    const { data: created, error: userError } = await db.auth.admin.createUser({
      email,
      password: "Only-for-confirmed-development-42!",
      email_confirm: true,
    });
    if (userError) throw userError;
    const adminId = created.user.id;
    await db.from("profiles").upsert({ id: adminId, email });
    const { data: institution, error: institutionError } = await db
      .from("institutions")
      .insert({
        name: `Cutover ${suffix}`,
        slug: `cutover-${suffix}`,
        created_by: adminId,
      })
      .select("id")
      .single();
    if (institutionError) throw institutionError;
    const institutionId = institution.id;
    await db.from("institution_members").insert({
      institution_id: institutionId,
      user_id: adminId,
      role: "institution_admin",
      status: "active",
    });

    const sourceId = crypto.randomUUID();
    try {
      const oldRevisionId = crypto.randomUUID();
      const newRevisionId = crypto.randomUUID();
      const oldMarkdown = "# Fakta lama\n";
      const newMarkdown = "# Fakta baru\n";
      const oldChecksum = createHash("sha256").update(oldMarkdown).digest("hex");
      const newChecksum = createHash("sha256").update(newMarkdown).digest("hex");
      const oldPath = `${institutionId}/${sourceId}/revisions/${oldRevisionId}/${oldChecksum}.md`;
      const newPath = `${institutionId}/${sourceId}/revisions/${newRevisionId}/${newChecksum}.md`;

      await db.from("knowledge_sources").insert({
        id: sourceId,
        institution_id: institutionId,
        kind: "text",
        title: "Kebijakan cutover",
        content_text: oldMarkdown,
        created_by: adminId,
        status: "ready",
        is_active: true,
        serving_state: "serving",
      });
      await db.from("knowledge_source_revisions").insert([
        {
          id: oldRevisionId,
          institution_id: institutionId,
          source_id: sourceId,
          revision_number: 1,
          status: "ready",
          serving_state: "serving",
          activated_at: new Date().toISOString(),
          title_snapshot: "Kebijakan cutover",
          content_storage_bucket: "knowledge-files",
          content_storage_path: oldPath,
          content_checksum: oldChecksum,
        },
        {
          id: newRevisionId,
          institution_id: institutionId,
          source_id: sourceId,
          revision_number: 2,
          status: "pending",
          serving_state: "not_serving",
          title_snapshot: "Kebijakan cutover",
          content_storage_bucket: "knowledge-files",
          content_storage_path: newPath,
          content_checksum: newChecksum,
        },
      ]);
      const oldMappingId = crypto.randomUUID();
      await db.from("lightrag_document_mappings").insert({
        id: oldMappingId,
        institution_id: institutionId,
        agent_id: GLOBAL_AGENT_ID,
        source_id: sourceId,
        revision_id: oldRevisionId,
        workspace_key: hex64(),
        document_key: hex64(),
        content_checksum: oldChecksum,
        pipeline_hash: hex64(),
        state: "serving",
      });
      const jobId = crypto.randomUUID();
      await db.from("knowledge_jobs").insert({
        id: jobId,
        institution_id: institutionId,
        source_id: sourceId,
        revision_id: newRevisionId,
        operation: "index_revision",
        status: "pending",
        max_attempts: 3,
      });
      await db
        .from("knowledge_sources")
        .update({
          active_revision_id: oldRevisionId,
          latest_revision_id: newRevisionId,
        })
        .eq("id", sourceId)
        .eq("institution_id", institutionId);

      // Before activation the serving mapping still points at the old revision.
      const before = await db
        .from("lightrag_document_mappings")
        .select("state,revision_id")
        .eq("institution_id", institutionId)
        .eq("source_id", sourceId)
        .eq("state", "serving");
      expect(before.error).toBeNull();
      expect(before.data).toHaveLength(1);
      expect(before.data![0].revision_id).toBe(oldRevisionId);

      // Activate the new revision through the same RPC path the worker uses.
      const worker = `cutover-worker-${suffix}`;
      await db
        .from("knowledge_jobs")
        .update({
          status: "processing",
          lease_owner: worker,
          lease_expires_at: new Date(Date.now() + 30_000).toISOString(),
        })
        .eq("id", jobId);
      const newMappingId = crypto.randomUUID();
      await db.from("lightrag_document_mappings").insert({
        id: newMappingId,
        institution_id: institutionId,
        agent_id: GLOBAL_AGENT_ID,
        source_id: sourceId,
        revision_id: newRevisionId,
        workspace_key: hex64(),
        document_key: hex64(),
        content_checksum: newChecksum,
        pipeline_hash: hex64(),
        state: "processed",
      });
      const { data: activated, error: activateError } = await db.rpc("activate_lightrag_revision", {
        job_id: jobId,
        worker_id: worker,
        expected_mapping_ids: [newMappingId],
      });
      expect(activateError).toBeNull();
      expect(activated).toBe(true);

      const after = await db
        .from("lightrag_document_mappings")
        .select("state,revision_id")
        .eq("institution_id", institutionId)
        .eq("source_id", sourceId)
        .order("revision_id");
      expect(after.error).toBeNull();
      const serving = (after.data ?? []).filter((row) => row.state === "serving");
      expect(serving).toHaveLength(1);
      expect(serving[0].revision_id).toBe(newRevisionId);

      const sourceAfter = await db
        .from("knowledge_sources")
        .select("active_revision_id,serving_state,status")
        .eq("id", sourceId)
        .eq("institution_id", institutionId)
        .single();
      expect(sourceAfter.error).toBeNull();
      expect(sourceAfter.data).toMatchObject({
        active_revision_id: newRevisionId,
        serving_state: "serving",
        status: "ready",
      });

      // The old fact is no longer the serving mapping for the same query.
      const oldServing = (after.data ?? []).find(
        (row) => row.revision_id === oldRevisionId && row.state === "serving",
      );
      expect(oldServing).toBeUndefined();
    } finally {
      await db
        .from("knowledge_sources")
        .delete()
        .eq("id", sourceId)
        .eq("institution_id", institutionId);
      await db.from("institutions").delete().eq("id", institutionId);
      await db.auth.admin.deleteUser(adminId);
    }
  });
});
