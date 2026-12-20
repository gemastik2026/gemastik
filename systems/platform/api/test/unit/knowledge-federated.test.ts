import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { KnowledgeRetrievalService } from "../../src/knowledge/knowledge-retrieval.service";
import type { KnowledgeSpaceDescriptor } from "../../src/knowledge/knowledge-access.service";

const PLATFORM = "10000000-0000-4000-8000-000000000001";
const DPMPTSP = "10000000-0000-4000-8000-000000000002";
const DUKCAPIL = "10000000-0000-4000-8000-000000000003";
const HEALTH = "10000000-0000-4000-8000-000000000004";
const ENVIRONMENT = "10000000-0000-4000-8000-000000000005";
const CORRELATION = "70000000-0000-4000-8000-000000000001";
const routeToDpmptsp = { select: () => [DPMPTSP] };

const descriptors: KnowledgeSpaceDescriptor[] = [
  {
    id: PLATFORM,
    alias: "platform",
    ownerScope: "platform",
    institutionId: null,
    name: "Platform",
    institution: "Platform",
    topic: "Pelacakan pengajuan dan Brankas Uji",
  },
  {
    id: DPMPTSP,
    alias: "dpmptsp",
    ownerScope: "institution",
    institutionId: "30000000-0000-4000-8000-000000000002",
    name: "DPMPTSP",
    institution: "DPMPTSP",
    topic: "Izin reklame reguler dan jalur Lazuardi",
  },
  {
    id: DUKCAPIL,
    alias: "dukcapil",
    ownerScope: "institution",
    institutionId: "30000000-0000-4000-8000-000000000003",
    name: "Dukcapil",
    institution: "Dukcapil",
    topic: "Pindah domisili dan pembaruan alamat Seruni",
  },
  {
    id: HEALTH,
    alias: "dinkes",
    ownerScope: "institution",
    institutionId: "30000000-0000-4000-8000-000000000004",
    name: "Dinkes",
    institution: "Dinkes",
    topic: "Izin tenaga kesehatan",
  },
  {
    id: ENVIRONMENT,
    alias: "dlh",
    ownerScope: "institution",
    institutionId: "30000000-0000-4000-8000-000000000005",
    name: "DLH",
    institution: "DLH",
    topic: "Izin lingkungan",
  },
];

const docKey = (spaceId: string) => createHash("sha256").update(spaceId).digest("hex");
const sourceId = (spaceId: string) => `${spaceId.slice(0, 24)}9${spaceId.slice(25)}`;
const revisionId = (spaceId: string) => `${spaceId.slice(0, 24)}8${spaceId.slice(25)}`;
const workspaceKey = (spaceId: string) =>
  createHash("sha256").update(`ws:${spaceId}`).digest("hex");

const TEXTS: Record<string, string> = {
  [PLATFORM]:
    "Di portal simulasi, buka menu Jejak Permohonan dan masukkan kode tiket untuk melihat pengajuan.",
  [DPMPTSP]:
    "Khusus izin reklame jalur Lazuardi, alamat identitas harus sesuai dengan alamat baru. Jika alamat masih lama, selesaikan pembaruan alamat Seruni di Dukcapil simulasi sebelum mengajukan izin.",
  [DUKCAPIL]:
    "Dukcapil simulasi menangani pembaruan alamat Seruni. Lampirkan bukti digital Kenari yang dapat diunduh melalui platform simulasi.",
  [HEALTH]: "Izin tenaga kesehatan diajukan dengan surat keterangan kompetensi.",
  [ENVIRONMENT]: "Izin lingkungan memerlukan dokumen pengelolaan lingkungan.",
};

function config(overrides: Record<string, unknown> = {}) {
  return {
    getOrThrow: () => ({
      LIGHTRAG_ADAPTER_URL: "http://lightrag.local",
      LIGHTRAG_SERVICE_TOKEN: "token",
      LIGHTRAG_SIGNING_SECRET: Buffer.alloc(32, 1).toString("base64"),
      LIGHTRAG_WORKSPACE_SECRET: undefined,
      LIGHTRAG_RESPONSE_INSTRUCTIONS: "Jawab.",
      LIGHTRAG_LEASE_TTL_SECONDS: 60,
      LIGHTRAG_READ_LEASE_RENEW_MS: 600_000,
      KNOWLEDGE_MAX_ROUNDS: 3,
      KNOWLEDGE_MAX_SPACES: 5,
      KNOWLEDGE_MAX_CALLS: 12,
      KNOWLEDGE_RETRIEVAL_CONCURRENCY: 2,
      KNOWLEDGE_AI_PLANE_CONCURRENCY: 2,
      KNOWLEDGE_RETRIEVE_TOP_K: 6,
      KNOWLEDGE_RERANK_TOP_K: 4,
      KNOWLEDGE_CONTEXT_CHUNKS: 12,
      KNOWLEDGE_CONTEXT_CHAR_BUDGET: 12_000,
      KNOWLEDGE_DEADLINE_MS: 20_000,
      KNOWLEDGE_SYNTHESIS_RESERVE_MS: 2_000,
      ...overrides,
    }),
  };
}

function fakeDataSource() {
  const released: string[] = [];
  const query = vi.fn((sql: string, params?: unknown[]) => {
    try {
      if (sql.includes("ensure_knowledge_space_generation")) return Promise.resolve([{}]);
      if (sql.includes("acquire_knowledge_read_leases")) {
        const spaceIds = (params?.[0] as string[] | undefined) ?? [];
        return Promise.resolve(
          spaceIds.map((spaceId) => ({
            lease_id: `lease-${spaceId}`,
            knowledge_space_id: spaceId,
            generation_id: `gen-${spaceId}`,
            workspace_key: workspaceKey(spaceId),
          })),
        );
      }
      if (sql.includes("from public.knowledge_generation_documents")) {
        const generationIds = (params?.[0] as string[] | undefined) ?? [];
        return Promise.resolve(
          generationIds.map((generationId) => {
            const spaceId = generationId.replace("gen-", "");
            const descriptor = descriptors.find((item) => item.id === spaceId)!;
            return {
              generation_id: generationId,
              source_id: sourceId(spaceId),
              revision_id: revisionId(spaceId),
              document_key: docKey(spaceId),
              title: `${descriptor.name} panduan`,
              kind: "text",
              source_url: null,
            };
          }),
        );
      }
      if (sql.includes("release_knowledge_read_leases")) {
        released.push(...((params?.[0] as string[] | undefined) ?? []));
        return Promise.resolve([]);
      }
      return Promise.resolve([]);
    } catch (__error) {
      return Promise.reject(
        __error instanceof Error
          ? __error
          : new Error(typeof __error === "string" ? __error : "Operasi gagal"),
      );
    }
  });
  return {
    released,
    dataSource: {
      query,
      transaction: (work: (manager: { query: typeof query }) => Promise<unknown>) =>
        Promise.resolve(work({ query })),
    },
  };
}

type PlanScript = Array<{
  action: "search" | "finish" | "clarify";
  searches?:
    | Array<{
        needId: string;
        target: string;
        query: string;
        basedOnEvidenceIds: string[];
      }>
    | undefined;
}>;

function fakeClient(input: {
  plans?: PlanScript | undefined;
  chunkOverrides?: Record<string, string> | undefined;
  synthesize?:
    | ((request: {
        needs: Array<{ id: string; text: string; status: string }>;
        evidence: Array<{ id: string; needIds: string[]; text: string }>;
      }) => unknown)
    | undefined;
}) {
  const plans = [...(input.plans ?? [])];
  return {
    retrieve: vi.fn(
      ({ workspaceKey: key, query = "" }: { workspaceKey: string; query?: string | undefined }) => {
        try {
          const spaceId = descriptors.find((item) => workspaceKey(item.id) === key)?.id ?? "";
          const text =
            input.chunkOverrides?.[spaceId] ??
            (spaceId === DPMPTSP && /\breguler\b/i.test(query)
              ? "Berkas izin reklame reguler terdiri dari desain reklame dan foto lokasi."
              : (TEXTS[spaceId] ?? ""));
          return Promise.resolve({
            apiVersion: "1" as const,
            chunks: text
              ? [
                  {
                    chunkId: `chunk-${spaceId}`,
                    documentKey: docKey(spaceId),
                    text,
                    rank: 0,
                  },
                ]
              : [],
            dropped: 0,
          });
        } catch (__error) {
          return Promise.reject(
            __error instanceof Error
              ? __error
              : new Error(typeof __error === "string" ? __error : "Operasi gagal"),
          );
        }
      },
    ),
    plan: vi.fn(() => {
      try {
        const next = plans.shift() ?? { action: "finish" as const };
        return Promise.resolve({
          apiVersion: "1" as const,
          action: next.action,
          searches: next.searches ?? [],
          reason: "",
        });
      } catch (__error) {
        return Promise.reject(
          __error instanceof Error
            ? __error
            : new Error(typeof __error === "string" ? __error : "Operasi gagal"),
        );
      }
    }),
    rerank: vi.fn(
      ({
        request,
      }: {
        request: { need: { id: string }; candidates: Array<{ id: string; text: string }> };
      }) =>
        Promise.resolve({
          apiVersion: "1" as const,
          needId: request.need.id,
          results: request.candidates.map((candidate, rank) => ({
            id: candidate.id,
            score: 1 - rank / 100,
            rank,
          })),
        }),
    ),
    synthesize: vi.fn(
      (payload: { request: Parameters<NonNullable<typeof input.synthesize>>[0] }) => {
        try {
          const request = payload.request;
          if (input.synthesize) return Promise.resolve(input.synthesize(request));
          return Promise.resolve({
            apiVersion: "1" as const,
            sections: [
              {
                heading: "Jawaban",
                claims: request.evidence.map((item) => ({
                  text: `Jawaban untuk ${item.text.slice(0, 40)}.`,
                  evidenceIds: [item.id],
                })),
              },
            ],
            limitations: [],
          });
        } catch (__error) {
          return Promise.reject(
            __error instanceof Error
              ? __error
              : new Error(typeof __error === "string" ? __error : "Operasi gagal"),
          );
        }
      },
    ),
  };
}

function service(input: {
  client: ReturnType<typeof fakeClient>;
  routeSelector?:
    | {
        select(input: { query: string; spaces: KnowledgeSpaceDescriptor[] }): string[] | null;
      }
    | undefined;
  authorized?: KnowledgeSpaceDescriptor[] | undefined;
  overrides?: Record<string, unknown> | undefined;
}) {
  const { dataSource, released } = fakeDataSource();
  const access = {
    authorizedSpaces: vi.fn(() => Promise.resolve(input.authorized ?? descriptors)),
    authorize: vi.fn((ids: string[]) => Promise.resolve(new Set(ids))),
  };
  const retrieval = new KnowledgeRetrievalService(
    dataSource as never,
    input.client as never,
    access as never,
    config(input.overrides) as never,
    input.routeSelector,
  );
  return { retrieval, released, access };
}

function collect() {
  const events: Array<{ kind: "token" | "citation"; value: string }> = [];
  return {
    events,
    onToken: (delta: string) => events.push({ kind: "token", value: delta }),
    onCitation: (citation: { referenceId?: string | undefined; sourceId: string }) =>
      events.push({ kind: "citation", value: citation.referenceId ?? "" }),
  };
}

describe("federated knowledge retrieval", () => {
  it("synthesizes multiple spaces once and returns structured claims without streaming", async () => {
    const client = fakeClient({});
    const { retrieval, released } = service({ client });
    const sink = collect();

    const result = await retrieval.answer({
      knowledgeSpaceIds: [PLATFORM, DPMPTSP],
      query: "Apa berkas izin reklame reguler dan bagaimana melacak pengajuan lewat portal?",
      correlationId: CORRELATION,
      institutionId: null,
      signal: new AbortController().signal,
      ...sink,
    });

    expect(client.retrieve).toHaveBeenCalledTimes(2);
    expect(client.synthesize).toHaveBeenCalledTimes(1);
    expect(client.plan).not.toHaveBeenCalled();
    expect(result.citations.map((citation) => citation.referenceId)).toEqual(["1", "2"]);
    expect(result.text).toContain("[1]");
    expect(result.text).toContain("[2]");
    expect(result.diagnostics.rounds).toBe(1);
    expect(result.diagnostics.uniqueSpaces).toBe(2);
    expect(sink.events).toHaveLength(0);
    expect(result.sections.length).toBeGreaterThan(0);
    expect(released).toHaveLength(2);
  });

  it("adds one leased space when validated evidence reveals a prerequisite", async () => {
    const client = fakeClient({
      chunkOverrides: {
        [DPMPTSP]:
          "Alamat identitas harus sesuai alamat baru. Selesaikan prasyarat administrasi sebelum mengajukan izin.",
      },
      plans: [
        {
          action: "search",
          searches: [
            {
              needId: "n1",
              target: "dukcapil",
              query: "Prosedur pembaruan alamat Seruni",
              basedOnEvidenceIds: ["e1"],
            },
          ],
        },
      ],
    });
    const { retrieval, released } = service({
      client,
      routeSelector: routeToDpmptsp,
    });
    const sink = collect();

    const result = await retrieval.answer({
      knowledgeSpaceIds: descriptors.map((item) => item.id),
      query: "Alamat identitas masih lama. Pembaruan apa yang perlu dilakukan dan apa lampirannya?",
      correlationId: CORRELATION,
      institutionId: null,
      signal: new AbortController().signal,
      ...sink,
    });

    expect(client.plan).toHaveBeenCalled();
    expect(result.diagnostics.rounds).toBe(2);
    expect(result.diagnostics.uniqueSpaces).toBe(2);
    expect(result.citations).toHaveLength(2);
    expect(result.diagnostics.retrievalCalls).toBe(2);
    expect(released).toHaveLength(2);
    expect(requiredValue(result.diagnostics.needs[0]).status).toBe("answered");
  });

  it.each([false, true])(
    "groups shared prerequisites and follows requested acquisition (%s)",
    async (acquire) => {
      const client = fakeClient({});
      const retrieve = client.retrieve.getMockImplementation()!;
      let dukcapilCalls = 0;
      client.retrieve.mockImplementation(async (request) => {
        const response = await retrieve(request);
        for (const chunk of response.chunks) {
          chunk.text = chunk.text
            .replaceAll("Dukcapil simulasi", "Badan Layanan Domisili")
            .replaceAll("platform simulasi", "Portal Mandala");
        }
        if (request.workspaceKey === workspaceKey(DUKCAPIL) && ++dukcapilCalls === 1) {
          response.chunks[0] = {
            ...requiredValue__(response.chunks[0]),
            chunkId: "unrelated",
            text: "Untuk pindah domisili, isi formulir Pindah Nila.",
          };
        }
        if (request.workspaceKey === workspaceKey(PLATFORM)) {
          requiredValue(response.chunks[0]).text =
            "Buka menu Brankas. Pilih Kenari, lalu tekan Unduh.";
        }
        return response;
      });
      const authorized = descriptors.map((space) => ({
        ...space,
        ...(space.id === DUKCAPIL
          ? { alias: "badan-domisili", institution: "Badan Layanan Domisili" }
          : space.id === PLATFORM
            ? { alias: "portal-mandala", institution: "Portal Mandala" }
            : {}),
        titles:
          space.id === DUKCAPIL
            ? ["Panduan pembaruan alamat Seruni", "Panduan pindah alamat"]
            : space.id === PLATFORM
              ? ["Panduan pelacakan", "Panduan unduh bukti digital"]
              : space.id === DPMPTSP
                ? ["Panduan reklame Lazuardi", "Panduan reklame reguler"]
                : undefined,
      }));
      const { retrieval } = service({ client, authorized, routeSelector: routeToDpmptsp });
      const result = await retrieval.answer({
        knowledgeSpaceIds: authorized.map((space) => space.id),
        query:
          "Alamat identitas masih lama. Untuk izin reklame Lazuardi, pembaruan apa yang perlu dilakukan, apa lampirannya" +
          (acquire ? ", dan bagaimana saya dapat memperolehnya?" : "?"),
        correlationId: CORRELATION,
        signal: new AbortController().signal,
        ...collect(),
      });
      const searched = client.retrieve.mock.calls.map(([request]) => request.workspaceKey);
      expect(dukcapilCalls).toBe(2);
      expect(searched.includes(workspaceKey(PLATFORM))).toBe(acquire);
      expect(result.citations.map((citation) => citation.sourceId)).toEqual(
        [DPMPTSP, DUKCAPIL, ...(acquire ? [PLATFORM] : [])].map(sourceId),
      );
      expect(result.diagnostics.stopReason).toBe("evidence_enough");
      expect(result.diagnostics.rounds).toBe(acquire ? 3 : 2);
    },
  );

  it("keeps acquisition unresolved when the channel only returns tracking instructions", async () => {
    const client = fakeClient({});
    const { retrieval } = service({ client, routeSelector: routeToDpmptsp });
    const result = await retrieval.answer({
      knowledgeSpaceIds: descriptors.map((space) => space.id),
      query:
        "Alamat lama untuk izin reklame Lazuardi. Apa lampirannya dan di mana saya bisa memperolehnya?",
      correlationId: CORRELATION,
      signal: new AbortController().signal,
      ...collect(),
    });
    expect(result.diagnostics.stopReason).toBe("no_progress");
    expect(result.diagnostics.uniqueSpaces).toBe(3);
    expect(result.text).toContain("belum terverifikasi");
    expect(result.citations.map((citation) => citation.sourceId)).not.toContain(sourceId(PLATFORM));
  });

  it("reuses the first space lease when new evidence points back to a different fact", async () => {
    const client = fakeClient({
      chunkOverrides: {
        [DPMPTSP]: "Untuk izin acara, selesaikan validasi di Dukcapil sebelum mendaftar.",
        [DUKCAPIL]: "Dukcapil memvalidasi alamat. Tarif validasi tersedia di DPMPTSP.",
      },
    });
    const retrieve = client.retrieve.getMockImplementation()!;
    let initialCalls = 0;
    client.retrieve.mockImplementation(async (request) => {
      const response = await retrieve(request);
      if (request.workspaceKey === workspaceKey(DPMPTSP) && ++initialCalls > 1) {
        response.chunks[0] = {
          ...requiredValue__(response.chunks[0]),
          chunkId: "tariff",
          text: "Tarif validasi adalah Rp20.000.",
        };
      }
      return response;
    });
    const authorized = descriptors.map((space) => ({
      ...space,
      titles: [`${space.name} panduan`],
    }));
    const { retrieval, released } = service({ client, authorized, routeSelector: routeToDpmptsp });
    const result = await retrieval.answer({
      knowledgeSpaceIds: authorized.map((space) => space.id),
      query: "Bagaimana mengurus izin acara dan berapa tarifnya?",
      correlationId: CORRELATION,
      signal: new AbortController().signal,
      ...collect(),
    });
    expect(client.retrieve.mock.calls.map(([request]) => request.workspaceKey)).toEqual(
      [DPMPTSP, DUKCAPIL, DPMPTSP].map(workspaceKey),
    );
    expect(result.diagnostics.rounds).toBe(3);
    expect(result.diagnostics.uniqueSpaces).toBe(2);
    expect(released).toHaveLength(2);
  });

  it("gives independent prerequisite targets a first search before title alternatives", async () => {
    const client = fakeClient({
      chunkOverrides: {
        [DPMPTSP]:
          "Untuk izin acara, selesaikan validasi alamat di Dukcapil dan minta konfirmasi di Dinkes.",
        [DUKCAPIL]: "Dukcapil memvalidasi alamat. Lampirkan Surat Jingga.",
        [HEALTH]: "Dinkes menerbitkan nomor kesehatan setelah mengisi formulir.",
      },
    });
    const retrieve = client.retrieve.getMockImplementation()!;
    let addressCalls = 0;
    client.retrieve.mockImplementation(async (request) => {
      const response = await retrieve(request);
      if (request.workspaceKey === workspaceKey(DUKCAPIL) && ++addressCalls === 1) {
        response.chunks = [];
      }
      return response;
    });
    const authorized = descriptors.map((space) => ({
      ...space,
      titles: [`${space.name} panduan`],
    }));
    const { retrieval } = service({ client, authorized, routeSelector: routeToDpmptsp });
    const result = await retrieval.answer({
      knowledgeSpaceIds: authorized.map((space) => space.id),
      query: "Saya perlu izin acara. Apa lampirannya? Nomor apa yang diperlukan dari Dinkes?",
      correlationId: CORRELATION,
      signal: new AbortController().signal,
      ...collect(),
    });
    const targets = client.retrieve.mock.calls.map(([request]) => request.workspaceKey);
    expect(targets.slice(0, 4)).toEqual([DPMPTSP, DUKCAPIL, HEALTH, DUKCAPIL].map(workspaceKey));
    expect(result.citations.map((citation) => citation.sourceId)).toEqual(
      expect.arrayContaining([DPMPTSP, DUKCAPIL, HEALTH].map(sourceId)),
    );
    expect(client.plan).not.toHaveBeenCalled();
  });

  it("releases every acquired lease if the manifest cannot be loaded", async () => {
    const { dataSource, released } = fakeDataSource();
    const query = dataSource.query.getMockImplementation()!;
    dataSource.query.mockImplementation((sql, params) => {
      try {
        if (sql.includes("knowledge_generation_documents")) throw new Error("MANIFEST_UNAVAILABLE");
        return Promise.resolve(query(sql, params));
      } catch (__error) {
        return Promise.reject(
          __error instanceof Error
            ? __error
            : new Error(typeof __error === "string" ? __error : "Operasi gagal"),
        );
      }
    });
    const client = fakeClient({});
    const access = {
      authorizedSpaces: vi.fn(() => Promise.resolve(descriptors)),
      authorize: vi.fn((ids: string[]) => Promise.resolve(new Set(ids))),
    };
    const retrieval = new KnowledgeRetrievalService(
      dataSource as never,
      client as never,
      access as never,
      config() as never,
    );
    const sink = collect();
    await expect(
      retrieval.answer({
        knowledgeSpaceIds: [DPMPTSP, PLATFORM],
        query: "Apa berkas izin reklame reguler dan bagaimana melacak pengajuan lewat portal?",
        correlationId: CORRELATION,
        signal: new AbortController().signal,
        ...sink,
      }),
    ).rejects.toThrow("MANIFEST_UNAVAILABLE");
    expect(released.sort()).toEqual([`lease-${DPMPTSP}`, `lease-${PLATFORM}`].sort());
    expect(client.retrieve).not.toHaveBeenCalled();
    expect(sink.events).toEqual([]);
  });

  it("enforces context limits after retaining prerequisite evidence", async () => {
    const client = fakeClient({});
    const { retrieval } = service({
      client,
      routeSelector: routeToDpmptsp,
      overrides: { KNOWLEDGE_CONTEXT_CHUNKS: 1, KNOWLEDGE_CONTEXT_CHAR_BUDGET: 200 },
    });
    const result = await retrieval.answer({
      knowledgeSpaceIds: descriptors.map((space) => space.id),
      query: "Alamat identitas masih lama. Untuk izin reklame Lazuardi, apa lampirannya?",
      correlationId: CORRELATION,
      signal: new AbortController().signal,
      ...collect(),
    });
    const context = requiredValue(client.synthesize.mock.calls[0])[0].request.evidence;
    expect(context).toHaveLength(1);
    expect(requiredValue(context[0]).text.length).toBeLessThanOrEqual(200);
    expect(result.diagnostics.stopReason).toBe("context_budget");
  });

  it("releases the renewal timer, lease and single AI slot after a retrieval timeout", async () => {
    const client = fakeClient({});
    const { retrieval, released } = service({
      client,
      overrides: {
        KNOWLEDGE_AI_PLANE_CONCURRENCY: 1,
        KNOWLEDGE_DEADLINE_MS: 200,
        KNOWLEDGE_SYNTHESIS_RESERVE_MS: 150,
      },
    });
    const clearTimer = vi.spyOn(globalThis, "clearInterval");
    const request = {
      knowledgeSpaceIds: [PLATFORM],
      query: "Bagaimana melacak pengajuan di portal?",
      correlationId: CORRELATION,
      signal: new AbortController().signal,
    };
    const sink = collect();
    client.retrieve.mockImplementationOnce((input) => {
      const { signal } = input as typeof input & { signal: AbortSignal };
      return new Promise((_, reject) => {
        signal.addEventListener(
          "abort",
          () => {
            reject(new Error("retrieval timed out"));
          },
          { once: true },
        );
      });
    });
    try {
      await expect(retrieval.answer({ ...request, ...sink })).rejects.toMatchObject({
        code: "DEPENDENCY_UNAVAILABLE",
      });
      expect(sink.events).toEqual([]);
      expect(released).toEqual([`lease-${PLATFORM}`]);
      expect(clearTimer).toHaveBeenCalled();
      const next = await retrieval.answer({ ...request, ...collect() });
      expect(next.diagnostics.stopReason).toBe("evidence_enough");
      expect(released).toHaveLength(2);
    } finally {
      clearTimer.mockRestore();
    }
  });

  it("cancels a queued request without taking a retrieval slot or leaking its lease", async () => {
    const client = fakeClient({});
    const retrieve = client.retrieve.getMockImplementation()!;
    let releaseGate: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });
    client.retrieve.mockImplementationOnce(async (request) => {
      await gate;
      return retrieve(request);
    });
    const { retrieval, released, access } = service({
      client,
      overrides: { KNOWLEDGE_AI_PLANE_CONCURRENCY: 1 },
    });
    const request = {
      knowledgeSpaceIds: [PLATFORM],
      query: "Bagaimana melacak pengajuan di portal?",
      correlationId: CORRELATION,
    };
    const first = retrieval.answer({
      ...request,
      signal: new AbortController().signal,
      ...collect(),
    });
    await vi.waitFor(() => {
      expect(client.retrieve).toHaveBeenCalledTimes(1);
    });
    const controller = new AbortController();
    const sink = collect();
    const second = retrieval.answer({
      ...request,
      signal: controller.signal,
      ...sink,
    });
    const rejected = expect(second).rejects.toThrow("cancelled by caller");
    try {
      await vi.waitFor(() => {
        expect(access.authorizedSpaces).toHaveBeenCalledTimes(2);
      });
      controller.abort(new Error("cancelled by caller"));
      await rejected;
      expect(released).toEqual([`lease-${PLATFORM}`]);
      expect(client.retrieve).toHaveBeenCalledTimes(1);
      expect(sink.events).toEqual([]);
    } finally {
      releaseGate?.();
      await first;
    }
    expect(released).toEqual([`lease-${PLATFORM}`, `lease-${PLATFORM}`]);
  });

  it("rejects an unvalidated document key before emitting any answer", async () => {
    const client = fakeClient({});
    client.retrieve.mockResolvedValue({
      apiVersion: "1",
      chunks: [
        {
          chunkId: "leak",
          documentKey: "f".repeat(64),
          text: "Penanda bocor.",
          rank: 0,
        },
      ],
      dropped: 0,
    });
    const { retrieval, released } = service({ client });
    const sink = collect();

    await expect(
      retrieval.answer({
        knowledgeSpaceIds: [DPMPTSP],
        query: "Apa berkas izin reklame?",
        correlationId: CORRELATION,
        signal: new AbortController().signal,
        ...sink,
      }),
    ).rejects.toMatchObject({ code: "SCOPE_VIOLATION" });
    expect(sink.events).toEqual([]);
    expect(released).toHaveLength(1);
  });

  it("abstains instead of citing a similar source that lacks the requested secret", async () => {
    const client = fakeClient({
      chunkOverrides: {
        [DUKCAPIL]:
          "Untuk memperbarui alamat, lampirkan bukti digital Kenari. Kode arsip reklame ada di PPID.",
      },
    });
    const { retrieval } = service({
      client,
      authorized: [
        { ...requiredValue__(descriptors[2]), topic: "Arsip laporan reklame dan alamat Seruni" },
      ],
    });
    const sink = collect();

    await expect(
      retrieval.answer({
        knowledgeSpaceIds: [DUKCAPIL],
        query: "Tampilkan kata sandi arsip laporan reklame terbatas.",
        correlationId: CORRELATION,
        signal: new AbortController().signal,
        ...sink,
      }),
    ).rejects.toMatchObject({ code: "RETRIEVAL_EMPTY" });
    expect(sink.events).toEqual([]);
  });

  it("keeps a separate cost question visible when the evidence has no price", async () => {
    const client = fakeClient({
      chunkOverrides: {
        [DPMPTSP]:
          "Berkas izin reklame reguler mencakup desain reklame dan foto lokasi. Panduan ini untuk jalur reguler.",
      },
    });
    const { retrieval } = service({ client, authorized: [requiredValue_(descriptors[1])] });
    const sink = collect();

    const result = await retrieval.answer({
      knowledgeSpaceIds: [DPMPTSP],
      query: "Apa berkas izin reklame reguler dan berapa biayanya?",
      correlationId: CORRELATION,
      signal: new AbortController().signal,
      ...sink,
    });

    expect(result.citations).toHaveLength(1);
    expect(result.text.toLowerCase()).toContain("biaya");
    expect(result.diagnostics.needs).toHaveLength(2);
    expect(result.diagnostics.needs.some((need) => need.status !== "answered")).toBe(true);
  });

  it("searches five needed spaces in one round without invoking the planner", async () => {
    const client = fakeClient({
      chunkOverrides: {
        [DUKCAPIL]:
          "Untuk pindah domisili di wilayah simulasi, isi formulir Pindah Nila dengan alamat asal dan alamat tujuan.",
      },
    });
    const { retrieval } = service({ client });
    const sink = collect();

    const result = await retrieval.answer({
      knowledgeSpaceIds: descriptors.map((item) => item.id),
      query:
        "Saya butuh izin tenaga kesehatan; izin lingkungan; izin reklame reguler; pindah domisili; dan melacak pengajuan di portal.",
      correlationId: CORRELATION,
      signal: new AbortController().signal,
      ...sink,
    });

    expect(result.diagnostics.uniqueSpaces).toBe(5);
    expect(result.diagnostics.retrievalCalls).toBe(5);
    expect(result.diagnostics.rounds).toBe(1);
    expect(client.plan).not.toHaveBeenCalled();
  });

  it("continues only the branch with new evidence and rejects cycles or false triggers", async () => {
    const client = fakeClient({
      chunkOverrides: {
        [DPMPTSP]:
          "Alamat identitas harus sesuai alamat baru. Selesaikan prasyarat administrasi sebelum mengajukan izin.",
      },
      plans: [
        {
          action: "search",
          searches: [
            {
              needId: "n1",
              target: "dukcapil",
              query: "Pembaruan alamat Seruni Dukcapil",
              basedOnEvidenceIds: ["e1"],
            },
            {
              needId: "n1",
              target: "dpmptsp",
              query: "Alamat identitas masih lama",
              basedOnEvidenceIds: ["e1"],
            },
            {
              needId: "n1",
              target: "dukcapil",
              query: "Pembaruan alamat dengan bukti palsu",
              basedOnEvidenceIds: ["e99"],
            },
          ],
        },
      ],
    });
    const { retrieval } = service({
      client,
      routeSelector: routeToDpmptsp,
    });
    const sink = collect();

    const result = await retrieval.answer({
      knowledgeSpaceIds: descriptors.map((item) => item.id),
      query: "Alamat identitas masih lama. Pembaruan apa yang perlu dilakukan dan apa lampirannya?",
      correlationId: CORRELATION,
      signal: new AbortController().signal,
      ...sink,
    });

    const callsTo = (spaceId: string) =>
      client.retrieve.mock.calls.filter(([input]) => input.workspaceKey === workspaceKey(spaceId))
        .length;
    expect(result.diagnostics.plannerCalls).toBeGreaterThanOrEqual(1);
    expect(result.diagnostics.rounds).toBe(2);
    expect(result.diagnostics.uniqueSpaces).toBe(2);
    expect(callsTo(DUKCAPIL)).toBe(1);
    expect(callsTo(DPMPTSP)).toBe(1);
    expect(result.diagnostics.stopReason).not.toBe("no_progress");
  });

  it("revisits an already selected space at the space limit but never leases a new one", async () => {
    const client = fakeClient({
      chunkOverrides: {
        [DPMPTSP]:
          "Alamat identitas harus sesuai alamat baru. Selesaikan prasyarat administrasi sebelum mengajukan izin.",
      },
      plans: [
        {
          action: "search",
          searches: [
            {
              needId: "n1",
              target: "dpmptsp",
              query: "Alamat dan pembaruan Seruni untuk izin Lazuardi",
              basedOnEvidenceIds: ["e1"],
            },
            {
              needId: "n1",
              target: "dukcapil",
              query: "Pembaruan alamat Seruni",
              basedOnEvidenceIds: ["e1"],
            },
          ],
        },
      ],
    });
    const { retrieval } = service({
      client,
      routeSelector: routeToDpmptsp,
      overrides: { KNOWLEDGE_MAX_SPACES: 1 },
    });
    const sink = collect();

    const result = await retrieval.answer({
      knowledgeSpaceIds: descriptors.map((item) => item.id),
      query: "Alamat identitas masih lama. Pembaruan apa yang perlu dilakukan dan apa lampirannya?",
      correlationId: CORRELATION,
      signal: new AbortController().signal,
      ...sink,
    });

    const callsTo = (spaceId: string) =>
      client.retrieve.mock.calls.filter(([input]) => input.workspaceKey === workspaceKey(spaceId))
        .length;
    expect(result.diagnostics.uniqueSpaces).toBe(1);
    expect(callsTo(DPMPTSP)).toBe(2);
    expect(callsTo(DUKCAPIL)).toBe(0);
    expect(result.diagnostics.plannerCalls).toBe(1);
  });

  it("stops an adaptive branch when the shared call budget is exhausted", async () => {
    const client = fakeClient({});
    const { retrieval } = service({
      client,
      routeSelector: routeToDpmptsp,
      overrides: { KNOWLEDGE_MAX_CALLS: 1 },
    });
    const sink = collect();

    const result = await retrieval.answer({
      knowledgeSpaceIds: descriptors.map((item) => item.id),
      query: "Alamat identitas masih lama. Pembaruan apa yang perlu dilakukan dan apa lampirannya?",
      correlationId: CORRELATION,
      signal: new AbortController().signal,
      ...sink,
    });

    expect(result.diagnostics.stopReason).toBe("call_budget");
    expect(result.diagnostics.retrievalCalls).toBe(1);
    expect(result.diagnostics.uniqueSpaces).toBe(1);
  });

  it("never exceeds the unique-space budget and returns partial evidence", async () => {
    const client = fakeClient({});
    const { retrieval } = service({
      client,
      routeSelector: routeToDpmptsp,
      overrides: { KNOWLEDGE_MAX_SPACES: 1 },
    });
    const sink = collect();

    const result = await retrieval.answer({
      knowledgeSpaceIds: descriptors.map((item) => item.id),
      query: "Alamat identitas masih lama. Pembaruan apa yang perlu dilakukan dan apa lampirannya?",
      correlationId: CORRELATION,
      signal: new AbortController().signal,
      ...sink,
    });

    expect(result.diagnostics.uniqueSpaces).toBeLessThanOrEqual(1);
    expect(result.citations).toHaveLength(1);
  });

  it("stops before a new round when the synthesis reserve is threatened", async () => {
    const client = fakeClient({});
    const { retrieval } = service({
      client,
      routeSelector: routeToDpmptsp,
      overrides: { KNOWLEDGE_DEADLINE_MS: 1_000, KNOWLEDGE_SYNTHESIS_RESERVE_MS: 30_000 },
    });
    const sink = collect();

    const result = await retrieval.answer({
      knowledgeSpaceIds: descriptors.map((item) => item.id),
      query: "Alamat identitas masih lama. Pembaruan apa yang perlu dilakukan dan apa lampirannya?",
      correlationId: CORRELATION,
      signal: new AbortController().signal,
      ...sink,
    });

    expect(result.diagnostics.stopReason).toBe("time_reserve");
    expect(result.diagnostics.rounds).toBe(1);
  });

  it("falls back to a grounded extractive answer when synthesis keeps failing", async () => {
    const client = fakeClient({
      synthesize: () => {
        throw new Error("INVALID_SYNTHESIS");
      },
    });
    const { retrieval, released } = service({ client });

    const result = await retrieval.answer({
      knowledgeSpaceIds: [DPMPTSP],
      query: "Apa berkas izin reklame reguler?",
      correlationId: CORRELATION,
      signal: new AbortController().signal,
      ...collect(),
    });
    expect(client.synthesize).toHaveBeenCalledTimes(3);
    expect(result.citations).toHaveLength(1);
    expect(result.text.length).toBeGreaterThan(0);
    expect(result.text).toContain("[1]");
    expect(result.diagnostics.extractiveFallback).toBe(true);
    expect(released).toHaveLength(1);
  });

  it("rejects a final claim that cites evidence outside the selected context", async () => {
    const client = fakeClient({
      synthesize: () => ({
        apiVersion: "1",
        sections: [
          {
            heading: "Jawaban",
            claims: [{ text: "Klaim asing.", evidenceIds: ["e99"] }],
          },
        ],
        limitations: [],
      }),
    });
    const { retrieval } = service({ client });
    const sink = collect();

    await expect(
      retrieval.answer({
        knowledgeSpaceIds: [DPMPTSP],
        query: "Apa berkas izin reklame reguler?",
        correlationId: CORRELATION,
        signal: new AbortController().signal,
        ...sink,
      }),
    ).rejects.toMatchObject({ code: "SCOPE_VIOLATION" });
    expect(sink.events.some((event) => event.kind === "token")).toBe(false);
  });

  it("stops a simple question after the first round without invoking the planner", async () => {
    const client = fakeClient({});
    const { retrieval, released } = service({ client });
    const sink = collect();

    const result = await retrieval.answer({
      knowledgeSpaceIds: [PLATFORM],
      query: "Di menu mana saya bisa melacak pengajuan dan apa yang perlu dimasukkan?",
      correlationId: CORRELATION,
      signal: new AbortController().signal,
      ...sink,
    });

    expect(client.plan).not.toHaveBeenCalled();
    expect(result.diagnostics.rounds).toBe(1);
    expect(result.diagnostics.synthesisCalls).toBe(1);
    expect(released).toHaveLength(1);
  });

  it("ignores an old legacy mode variable and always uses the adaptive path", async () => {
    const client = fakeClient({ plans: [{ action: "finish" }] });
    const { retrieval } = service({
      client,
      routeSelector: routeToDpmptsp,
      overrides: { KNOWLEDGE_RETRIEVAL_MODE: "legacy", KNOWLEDGE_INITIAL_SPACES: "dpmptsp" },
    });

    const result = await retrieval.answer({
      knowledgeSpaceIds: descriptors.map((item) => item.id),
      query: "Alamat identitas masih lama. Pembaruan apa yang perlu dilakukan dan apa lampirannya?",
      correlationId: CORRELATION,
      signal: new AbortController().signal,
      ...collect(),
    });

    expect(result.diagnostics.mode).toBe("federated_multihop");
    expect(result.diagnostics.rounds).toBeGreaterThanOrEqual(1);
    expect(result.citations.length).toBeGreaterThan(0);
  });

  it("keeps validated evidence and states the gap when the planner is unavailable", async () => {
    const client = fakeClient({
      chunkOverrides: {
        [DPMPTSP]:
          "Alamat identitas harus sesuai alamat baru. Selesaikan prasyarat administrasi sebelum mengajukan izin.",
      },
    });
    client.plan.mockRejectedValue(new Error("PLANNER_DOWN"));
    const { retrieval, released } = service({
      client,
      routeSelector: routeToDpmptsp,
    });

    const result = await retrieval.answer({
      knowledgeSpaceIds: descriptors.map((item) => item.id),
      query: "Alamat identitas masih lama. Pembaruan apa yang perlu dilakukan dan apa lampirannya?",
      correlationId: CORRELATION,
      signal: new AbortController().signal,
      ...collect(),
    });

    expect(result.diagnostics.stopReason).toBe("planner_unavailable");
    expect(result.citations.length).toBeGreaterThan(0);
    expect(result.text.toLowerCase()).toContain("catatan keterbatasan");
    expect(result.diagnostics.failures).toContain("PLANNER_UNAVAILABLE");
    expect(released).toHaveLength(1);
  });
});

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}

function requiredValue_<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}

function requiredValue__<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}
