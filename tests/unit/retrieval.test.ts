import { describe, expect, it, vi } from "vitest";

const rpc = vi.fn();
const query = {
  select: vi.fn(), eq: vi.fn(), in: vi.fn(), or: vi.fn(),
};
query.select.mockReturnValue(query); query.eq.mockReturnValue(query); query.in.mockReturnValue(query); query.or.mockResolvedValue({ data: [{ source_id: "source-1", skill_id: "another-skill" }], error: null });
vi.mock("@/lib/ai/gateway", () => ({ aiGateway: { embed: vi.fn().mockResolvedValue([Array.from({ length: 768 }, () => 1)]) } }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminSupabase: () => ({ rpc, from: () => query }) }));

import { retrieveKnowledge } from "@/lib/knowledge/retrieval";

describe("retrieveKnowledge", () => {
  it("rejects an RPC row whose defensive scope belongs to another skill", async () => {
    rpc.mockResolvedValueOnce({ data: [{ chunk_id: "chunk-1", source_id: "source-1", source_title: "SOP", content: "Evidence", location: {}, similarity: 0.9 }], error: null });
    await expect(retrieveKnowledge({ institutionId: "institution", agentId: "agent", skillId: "requested-skill", query: "Apa SOP?" }))
      .rejects.toMatchObject({ code: "RETRIEVAL_SCOPE" });
    expect(query.or).toHaveBeenCalledWith("skill_id.is.null,skill_id.eq.requested-skill");
  });
});
