import { describe, expect, it } from "vitest";
import { createReadOnlyAgentTools } from "@/lib/gov-agent/tools";

describe("createReadOnlyAgentTools", () => {
  const mockContext = {
    retrieve: async (_query: string) => ({ nodes: [], citations: [] }),
    lookupByTicket: async (_ticketNumber: string) => ({ status: "Diproses" }),
  };

  it("returns two tools", () => {
    const tools = createReadOnlyAgentTools(mockContext);
    expect(tools).toHaveLength(2);
  });

  it("has knowledge_search tool", () => {
    const tools = createReadOnlyAgentTools(mockContext);
    const ks = tools.find((t) => t.metadata.name === "knowledge_search");
    expect(ks).toBeDefined();
    expect(ks!.metadata.description).toContain("published government knowledge");
  });

  it("has ppid_lookup_status tool", () => {
    const tools = createReadOnlyAgentTools(mockContext);
    const pls = tools.find((t) => t.metadata.name === "ppid_lookup_status");
    expect(pls).toBeDefined();
    expect(pls!.metadata.description).toContain("PPID status");
  });

  it("knowledge_search execute calls retrieve", async () => {
    const retrieve = async (q: string) => ({ nodes: [{ id: "1", content: q, score: 0.95 }], citations: [] });
    const tools = createReadOnlyAgentTools({ ...mockContext, retrieve });
    const ks = tools.find((t) => t.metadata.name === "knowledge_search")!;
    const result = await (ks as unknown as { call(input: Record<string, unknown>): Promise<unknown> }).call({ query: "anggaran" });
    expect(result).toEqual({ nodes: [{ id: "1", content: "anggaran", score: 0.95 }], citations: [] });
  });

  it("ppid_lookup_status execute calls lookupByTicket", async () => {
    const lookupByTicket = async (t: string) => ({ ticket: t, status: "Selesai" });
    const tools = createReadOnlyAgentTools({ ...mockContext, lookupByTicket });
    const pls = tools.find((t) => t.metadata.name === "ppid_lookup_status")!;
    const result = await (pls as unknown as { call(input: Record<string, unknown>): Promise<unknown> }).call({ ticketNumber: "001/PPID/VII/2026" });
    expect(result).toEqual({ ticket: "001/PPID/VII/2026", status: "Selesai" });
  });
});
