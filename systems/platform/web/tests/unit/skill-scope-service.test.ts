import { describe, expect, it, vi } from "vitest";
import { getSkillCollection } from "@/lib/skills/queries";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";
import type { ResourceScope } from "@/lib/resources/scope";

const mockData = {
  skills: [
    {
      id: "00000000-0000-4000-8000-000000000001",
      name: "test-skill",
      description: "A test skill",
      publication_status: "published",
      archived_at: null,
      package_revision_id: "00000000-0000-4000-8000-000000000010",
      lock_version: 1,
      updated_at: "2026-07-27T00:00:00.000Z",
    },
  ],
};

vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabase: () => ({
    from: () => ({
      select: () => ({
        eq: () => ({
          eq: () => ({
            is: () => ({
              order: () => ({
                then: (fn: any) => fn({ data: mockData.skills, error: null }),
              }),
            }),
            order: () => ({
              then: (fn: any) => fn({ data: mockData.skills, error: null }),
            }),
          }),
        }),
      }),
    }),
  }),
}));

describe("getSkillCollection", () => {
  it("returns skills for platform scope", async () => {
    const scope: ResourceScope = { kind: "platform" };
    const result = await getSkillCollection(scope);
    expect(result.skills).toHaveLength(1);
    expect(result.skills[0].name).toBe("test-skill");
    expect(result.skills[0].agentId).toBe(GLOBAL_AGENT_ID);
    expect(result.skills[0].publicationStatus).toBe("published");
  });

  it("returns skills for institution scope", async () => {
    const scope: ResourceScope = {
      kind: "institution",
      institutionId: "00000000-0000-4000-8000-000000000002",
      institutionSlug: "test-inst",
    };
    const result = await getSkillCollection(scope);
    expect(result.skills).toHaveLength(1);
    expect(result.skills[0].agentId).toBe(GLOBAL_AGENT_ID);
  });

  it("maps fields correctly", async () => {
    const scope: ResourceScope = { kind: "platform" };
    const result = await getSkillCollection(scope);
    const skill = result.skills[0];
    expect(skill.id).toBe(mockData.skills[0].id);
    expect(skill.name).toBe(mockData.skills[0].name);
    expect(skill.description).toBe(mockData.skills[0].description);
    expect(skill.publicationStatus).toBe("published");
    expect(skill.archivedAt).toBeNull();
    expect(skill.activePackageRevisionId).toBe(mockData.skills[0].package_revision_id);
    expect(skill.lockVersion).toBe(mockData.skills[0].lock_version);
    expect(skill.updatedAt).toBe(mockData.skills[0].updated_at);
  });

  it("defaults null publication_status to unpublished", async () => {
    const skillsWithNullStatus = [{
      ...mockData.skills[0],
      publication_status: null,
    }];
    const mockWithNull = {
      skills: skillsWithNullStatus,
    };

    vi.mock("@/lib/supabase/admin", () => ({
      createAdminSupabase: () => ({
        from: () => ({
          select: () => ({
            eq: () => ({
              eq: () => ({
                is: () => ({
                  order: () => ({
                    then: (fn: any) => fn({ data: mockWithNull.skills, error: null }),
                  }),
                }),
              }),
            }),
          }),
        }),
      }),
    }));

    const scope: ResourceScope = { kind: "platform" };
    const result = await getSkillCollection(scope);
    expect(result.skills[0].publicationStatus).toBe("unpublished");
  });
});
