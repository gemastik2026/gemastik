import { describe, expect, it, vi } from "vitest";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";
import { getAgentSkillCollection } from "@/lib/agents/service";

const institutionId = "00000000-0000-4000-8000-000000000002";
const skillId = "00000000-0000-4000-8000-000000000003";

vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabase: () => ({
    from: (table: string) => {
      if (table === "agents") {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: {
                  id: GLOBAL_AGENT_ID,
                  institution_id: null,
                  name: "Gov-Agent",
                  description: "",
                  instructions: "",
                  fallback_message: "",
                  lock_version: 1,
                },
                error: null,
              }),
            }),
          }),
        };
      }

      return {
        select: () => ({
          eq: () => ({
            eq: () => ({
              eq: () => ({
                order: async () => ({
                  data: [{
                    id: skillId,
                    name: "Informasi publik",
                    description: "Menjawab pertanyaan informasi publik.",
                    publication_status: "published",
                    archived_at: null,
                    package_revision_id: "00000000-0000-4000-8000-000000000004",
                    lock_version: 1,
                    updated_at: "2026-07-29T00:00:00.000Z",
                  }],
                  error: null,
                }),
              }),
            }),
          }),
        }),
      };
    },
  }),
}));

describe("getAgentSkillCollection", () => {
  it("loads institution skills when given the workspace slug", async () => {
    await expect(getAgentSkillCollection(institutionId, "ppid", GLOBAL_AGENT_ID))
      .resolves.toMatchObject({
        skills: [{ id: skillId }],
      });
  });
});
