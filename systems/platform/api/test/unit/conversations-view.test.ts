import { describe, expect, it, vi } from "vitest";
import { instantiate, requiredValue } from "../helpers/runtime";
import { conversationViewSchema } from "../../src/conversations/contracts";
import { ConversationsService } from "../../src/conversations/conversations.service";
import type { ServiceOfferHistory } from "../../src/conversations/agent/service-registry.service";

const conversationId = "00000000-0000-4000-8000-000000000001";
const agentId = "00000000-0000-4000-8000-000000000002";
const userId = "00000000-0000-4000-8000-000000000011";
const assistantId = "00000000-0000-4000-8000-000000000012";
const offerA = "00000000-0000-4000-8000-000000000101";
const offerB = "00000000-0000-4000-8000-000000000102";
const offerC = "00000000-0000-4000-8000-000000000103";
const serviceId = "00000000-0000-4000-8000-000000000201";

function offer(overrides: Partial<ServiceOfferHistory>): ServiceOfferHistory {
  return {
    offerId: offerA,
    serviceId,
    serviceName: "Layanan A",
    connectionName: "Koneksi A",
    institution: "Instansi A",
    summary: "Ringkasan A",
    switchingFrom: null,
    state: "accepted",
    createdAt: "2026-12-16T10:00:00.000Z",
    expiresAt: "2026-12-16T10:15:00.000Z",
    decidedAt: "2026-12-16T10:05:00.000Z",
    activationFailed: false,
    afterOrdinal: -1,
    ...overrides,
  };
}

function createService(input: {
  messages: Array<Record<string, unknown>>;
  offers: ServiceOfferHistory[];
  pendingOffer?: Record<string, unknown> | null | undefined;
}) {
  const query = vi.fn((sql: string) =>
    Promise.resolve().then(() => {
      if (sql.includes("from public.agent_conversations")) {
        return [
          {
            id: conversationId,
            institution_id: null,
            agent_id: agentId,
            public_state: "active",
            version: 3,
            session_status: "active",
            expires_at: new Date("2027-01-01T00:00:00.000Z"),
          },
        ];
      }
      if (sql.includes("from public.agent_messages")) return input.messages;
      if (sql.includes("from public.agent_workflow_snapshots")) return [{ gate_state: {} }];
      return [];
    }),
  );
  const services = {
    loadState: vi.fn(() =>
      Promise.resolve({
        active: null,
        pendingOffer: input.pendingOffer
          ? {
              offerId: input.pendingOffer["offerId"],
              skillId: serviceId,
              revisionId: "revision",
              connectionId: "connection",
              serviceName: input.pendingOffer["serviceName"],
              connectionName: "Koneksi",
              institution: "Instansi",
              summary: "Ringkasan",
              activationVersion: 0,
              createdAt: "2026-12-16T11:45:00.000Z",
              expiresAt: "2026-12-16T12:00:00.000Z",
            }
          : null,
        activationVersion: 0,
      }),
    ),
    loadOfferHistory: vi.fn(() => Promise.resolve(input.offers)),
    end: vi.fn(() => Promise.resolve(1)),
  };
  const service = instantiate(ConversationsService, [
    { query },
    {},
    services,
    { loadEntry: vi.fn(() => Promise.resolve(null)) },
  ]);
  return { service, services, query };
}

describe("conversation view service offer timeline", () => {
  it("merges offers by after_ordinal and sorts ties by created_at and id", async () => {
    const { service } = createService({
      messages: [
        {
          id: userId,
          ordinal: 0,
          role: "user",
          content: "Saya ingin mengajukan KTP",
          status: "committed",
          citations: [],
          attachment_ids: [],
          metadata: { source: "citizen" },
          created_at: "2026-12-16T09:00:00.000Z",
        },
        {
          id: assistantId,
          ordinal: 1,
          role: "assistant",
          content: "Untuk memulai pengajuan, siapkan dokumen.",
          status: "committed",
          citations: [],
          attachment_ids: [],
          metadata: { source: "assistant" },
          created_at: "2026-12-16T09:01:00.000Z",
        },
      ],
      offers: [
        offer({
          offerId: offerC,
          serviceName: "Layanan C",
          afterOrdinal: 0,
          createdAt: "2026-12-16T09:02:00.000Z",
        }),
        offer({
          offerId: offerB,
          serviceName: "Layanan B",
          afterOrdinal: 0,
          createdAt: "2026-12-16T09:02:00.000Z",
        }),
        offer({ offerId: offerA, serviceName: "Layanan A", afterOrdinal: -1 }),
      ],
    });

    const loaded = await service.loadView(conversationId, "a".repeat(64));
    expect(loaded).not.toBeNull();
    const view = requiredValue(loaded);
    expect(conversationViewSchema.parse(view)).toEqual(view);
    expect(view.messages.map((message) => message.id)).toEqual([
      offerA,
      userId,
      offerB,
      offerC,
      assistantId,
    ]);
    const cards = view.messages.filter(
      (message): message is Extract<typeof message, { kind: "service_offer" }> => "kind" in message,
    );
    expect(cards).toHaveLength(3);
    expect(new Set(cards.map((card) => card.id)).size).toBe(3);
    expect(cards[0]).toMatchObject({
      kind: "service_offer",
      id: offerA,
      state: "accepted",
      serviceName: "Layanan A",
      connectionName: "Koneksi A",
      switchingFrom: null,
      decidedAt: "2026-12-16T10:05:00.000Z",
      activationFailed: false,
    });
  });

  it("keeps snapshot detail without consulting live connections and hides only proven legacy automation", async () => {
    const { service } = createService({
      messages: [
        {
          id: userId,
          ordinal: 0,
          role: "user",
          content: "Setujui pemilihan layanan.",
          status: "committed",
          citations: [],
          attachment_ids: [],
          metadata: { source: "citizen" },
          created_at: "2026-12-16T09:00:00.000Z",
        },
        {
          id: assistantId,
          ordinal: 1,
          role: "user",
          content: "Setujui pemilihan layanan.",
          status: "committed",
          citations: [],
          attachment_ids: [],
          metadata: { automated: true, source: "service_selection" },
          created_at: "2026-12-16T09:01:00.000Z",
        },
      ],
      offers: [
        offer({
          offerId: offerB,
          serviceName: "Layanan Lama",
          connectionName: null,
          switchingFrom: null,
          state: "rejected",
          decidedAt: "2026-12-16T10:10:00.000Z",
          afterOrdinal: 0,
        }),
      ],
    });

    const loaded = await service.loadView(conversationId, "a".repeat(64));
    expect(loaded).not.toBeNull();
    const view = requiredValue(loaded);
    expect(view.messages.map((message) => message.id)).toEqual([userId, offerB]);
    const second = requiredValue(view.messages[1]);
    if (!("kind" in second)) throw new Error("Pesan kedua bukan kartu penawaran");
    expect(second.connectionName).toBeNull();
    expect(second.switchingFrom).toBeNull();
    expect(second.decidedAt).toBe("2026-12-16T10:10:00.000Z");
  });

  it("restores the active offer prompt with snapshot identity", async () => {
    const { service } = createService({
      messages: [],
      offers: [
        offer({
          offerId: offerA,
          state: "pending",
          decidedAt: null,
          serviceName: "Layanan Pending",
          afterOrdinal: -1,
        }),
      ],
      pendingOffer: { offerId: offerA, serviceName: "Layanan Pending" },
    });
    const loaded = await service.loadView(conversationId, "a".repeat(64));
    expect(loaded).not.toBeNull();
    const view = requiredValue(loaded);
    expect(view.prompt).toMatchObject({
      kind: "service_offer",
      offerId: offerA,
      serviceName: "Layanan Pending",
      createdAt: "2026-12-16T11:45:00.000Z",
    });
    expect(view.messages).toHaveLength(1);
    expect(requiredValue(view.messages[0])).toMatchObject({
      kind: "service_offer",
      id: offerA,
      role: "assistant",
      serviceId,
      serviceName: "Layanan Pending",
      state: "pending",
      decidedAt: null,
    });
  });

  it("rejects conversation views that leak non-contract fields", () => {
    expect(
      conversationViewSchema.safeParse({
        conversationId,
        version: 0,
        state: "active",
        messages: [
          {
            kind: "service_offer",
            id: offerA,
            role: "assistant",
            serviceId,
            serviceName: "Layanan A",
            connectionName: null,
            institution: "Instansi A",
            summary: "",
            switchingFrom: null,
            state: "accepted",
            createdAt: "2026-12-16T10:00:00.000Z",
            expiresAt: "2026-12-16T10:15:00.000Z",
            decidedAt: "2026-12-16T10:05:00.000Z",
            activationFailed: false,
          },
        ],
        prompt: null,
        activeService: null,
        mcpApp: null,
      }).success,
    ).toBe(true);
    expect(
      conversationViewSchema.safeParse({
        conversationId,
        version: 0,
        state: "active",
        messages: [
          {
            kind: "service_offer",
            id: offerA,
            role: "assistant",
            serviceId,
            serviceName: "Layanan A",
            institution: "Instansi A",
            state: "unknown",
            createdAt: "2026-12-16T10:00:00.000Z",
            expiresAt: "2026-12-16T10:15:00.000Z",
          },
        ],
        prompt: null,
        activeService: null,
        mcpApp: null,
      }).success,
    ).toBe(false);
  });
});
