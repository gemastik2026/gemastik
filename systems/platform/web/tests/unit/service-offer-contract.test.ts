import { describe, expect, it } from "vitest";
import { conversationViewSchema } from "@/lib/gov-agent/contracts";

const base = {
  conversationId: "00000000-0000-4000-8000-000000000601",
  version: 4,
  state: "active",
  prompt: null,
  activeService: null,
  mcpApp: null,
};

const offerId = "00000000-0000-4000-8000-000000000602";
const serviceId = "00000000-0000-4000-8000-000000000603";
const messageId = "00000000-0000-4000-8000-000000000604";

describe("conversation service offer contract", () => {
  it("accepts text messages and structured service offer cards together", () => {
    const parsed = conversationViewSchema.parse({
      ...base,
      messages: [
        {
          id: messageId,
          role: "user",
          content: "Saya ingin mengajukan KTP",
          status: "committed",
          citations: [],
          attachments: [],
        },
        {
          kind: "service_offer",
          id: offerId,
          role: "assistant",
          serviceId,
          serviceName: "Pengajuan KTP Elektronik",
          connectionName: "Koneksi Dukcapil",
          institution: "Disdukcapil Bojonegoro",
          summary: "Ringkasan layanan",
          switchingFrom: null,
          state: "accepted",
          createdAt: "2026-12-17T03:30:00.000Z",
          expiresAt: "2026-12-17T03:45:00.000Z",
          decidedAt: "2026-12-17T03:42:00.000Z",
          activationFailed: false,
        },
      ],
    });
    expect(parsed.messages).toHaveLength(2);
    expect(parsed.messages[1]).toMatchObject({ kind: "service_offer", state: "accepted" });
  });

  it("rejects unknown offer states and missing stable identity", () => {
    expect(
      conversationViewSchema.safeParse({
        ...base,
        messages: [
          {
            kind: "service_offer",
            id: offerId,
            role: "assistant",
            serviceId,
            serviceName: "Layanan",
            institution: "Instansi",
            state: "cancelled",
            createdAt: "2026-12-17T03:30:00.000Z",
            expiresAt: "2026-12-17T03:45:00.000Z",
          },
        ],
      }).success,
    ).toBe(false);
    expect(
      conversationViewSchema.safeParse({
        ...base,
        messages: [
          {
            kind: "service_offer",
            serviceId,
            serviceName: "Layanan",
            institution: "Instansi",
            state: "pending",
            createdAt: "2026-12-17T03:30:00.000Z",
            expiresAt: "2026-12-17T03:45:00.000Z",
          },
        ],
      }).success,
    ).toBe(false);
  });
});
