import { describe, expect, it, vi } from "vitest";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";
import { getAgentSkillCollection } from "@/lib/agents/service";
import { createInstitutionManagementContext } from "@/lib/resources/management-context";
import type { VerifiedActor } from "@/lib/auth/types";

const institutionId = "00000000-0000-4000-8000-000000000002";
const skillId = "00000000-0000-4000-8000-000000000003";

const mocks = vi.hoisted(() => ({
  getSkillCollection: vi.fn(),
}));

vi.mock("@/lib/skills/queries", () => ({
  getSkillCollection: mocks.getSkillCollection,
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabase: () => ({
    from: (table: string) => {
      if (table === "agents") {
        return {
          select: () => ({
            eq: () => ({
              is: () => ({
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
          }),
        };
      }

      return {
        select: () => ({
          eq: () => ({
            eq: () => ({
              eq: () => ({
                order: async () => ({
                  data: [
                    {
                      id: skillId,
                      name: "Informasi publik",
                      description: "Menjawab pertanyaan informasi publik.",
                      publication_status: "published",
                      archived_at: null,
                      package_revision_id: "00000000-0000-4000-8000-000000000004",
                      lock_version: 1,
                      updated_at: "2026-07-29T00:00:00.000Z",
                    },
                  ],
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
    const membership = {
      institutionId,
      institutionSlug: "ppid",
      institutionName: "PPID",
      institutionLogoUrl: "",
      institutionStatus: "active" as const,
      membershipStatus: "active" as const,
      role: "institution_admin" as const,
    };
    const actor: VerifiedActor = {
      id: "00000000-0000-4000-8000-000000000006",
      email: "admin@example.test",
      displayName: "Admin",
      globalRole: null,
      disabled: false,
      memberships: [membership],
    };
    const management = createInstitutionManagementContext({ actor, membership }, "ppid");
    mocks.getSkillCollection.mockResolvedValue({
      skills: [
        {
          id: skillId,
          name: "Informasi publik",
          description: "Menjawab pertanyaan informasi publik.",
          publicationStatus: "published",
          archivedAt: null,
          activePackageRevisionId: "00000000-0000-4000-8000-000000000004",
          lockVersion: 1,
          updatedAt: "2026-07-29T00:00:00.000Z",
        },
      ],
    });

    await expect(getAgentSkillCollection(management, GLOBAL_AGENT_ID)).resolves.toMatchObject({
      skills: [{ id: skillId }],
    });
    expect(mocks.getSkillCollection).toHaveBeenCalledWith({
      management,
      ownerFilter: { kind: "institution", institutionId },
      cursor: null,
    });
  });
});
