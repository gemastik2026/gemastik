import { describe, expect, it, vi } from "vitest";
import { answerInformation, retrieveInformation } from "@/lib/lightrag/information";
import type { LightRagClient } from "@/lib/lightrag/client";

vi.mock("@/lib/env", () => ({
  serverEnv: () => ({
    NEXT_PUBLIC_SUPABASE_URL: "https://test.supabase.co",
    SUPABASE_SECRET_KEY: "test-secret-key",
    LIGHTRAG_WORKSPACE_SECRET: Buffer.alloc(32, 7).toString("base64"),
    LIGHTRAG_ADAPTER_URL: "http://ai-plane-tunnel:19621",
    LIGHTRAG_SERVICE_TOKEN: "s".repeat(40),
    LIGHTRAG_SIGNING_SECRET: Buffer.alloc(32, 9).toString("base64"),
  }),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabase: () => ({}) as never,
}));

function fakeQueryClient(events: Array<Record<string, unknown>>) {
  const queryStream = vi.fn<(...args: [string, string]) => AsyncGenerator<Record<string, unknown>>>(async function* (this: void, _workspace: string, _query: string) {
    for (const event of events) yield event;
  });
  return { queryStream } as unknown as LightRagClient & {
    queryStream: typeof queryStream;
  };
}

const noEvidenceEvents = () => [
  { version: 1, type: "references", references: [] },
  { version: 1, type: "done", finishReason: "no_evidence" },
];

function infoInput(overrides: Record<string, unknown> = {}) {
  return {
    query: "Apa kebijakannya?",
    institutionId: "00000000-0000-4000-8000-000000000001",
    agentId: "00000000-0000-4000-8000-000000000002",
    signal: AbortSignal.timeout(5_000),
    onCitation: vi.fn(),
    onToken: vi.fn(),
    projectCitations: vi.fn(async () => []),
    ...overrides,
  } as never;
}

describe("answerInformation", () => {
  it("validates every reference before forwarding any answer delta", async () => {
    const order: string[] = [];
    const client = fakeQueryClient([
      { version: 1, type: "references", references: [{ referenceId: "1", documentKey: "a".repeat(64) }] },
      { version: 1, type: "token", delta: "Jawaban " },
      { version: 1, type: "token", delta: "resmi." },
      { version: 1, type: "done", finishReason: "stop" },
    ]);
    const project = vi.fn(async () => {
      order.push("validated");
      return [{ sourceId: "source-1", title: "Policy", location: { type: "url" } }];
    });
    const result = await answerInformation(infoInput({
      client, projectCitations: project,
      onCitation: () => order.push("citation"),
      onToken: (delta: string) => order.push(`token:${delta}`),
    }));
    expect(order).toEqual(["validated", "citation", "token:Jawaban ", "token:resmi."]);
    expect(result.text).toBe("Jawaban resmi.");
    expect(client.queryStream).toHaveBeenCalledOnce();
  });

  it("sends only sanitized query text in the adapter body", async () => {
    const client = fakeQueryClient(noEvidenceEvents());
    await answerInformation(infoInput({
      client,
      query: "status NIK [REDACTED]",
      institutionId: "00000000-0000-4000-8000-000000000001",
      agentId: "00000000-0000-4000-8000-000000000002",
    }));
    expect(client.queryStream.mock.calls[0][1]).toBe("status NIK [REDACTED]");
    expect(JSON.stringify(client.queryStream.mock.calls[0])).not.toContain("00000000");
  });
});

describe("retrieveInformation", () => {
  it("returns after validated references without waiting for answer tokens", async () => {
    const project = vi.fn(async () => [{ sourceId: "source-1", title: "Policy", location: { type: "file" } }]);
    const client = {
      async *queryStream() {
        yield { version: 1, type: "references", references: [{ referenceId: "1", documentKey: "a".repeat(64) }] };
        throw new Error("tokens should not be read");
      },
    } as never;

    await expect(retrieveInformation(infoInput({ client, projectCitations: project }))).resolves.toEqual([
      { sourceId: "source-1", title: "Policy", location: { type: "file" } },
    ]);
  });
});
