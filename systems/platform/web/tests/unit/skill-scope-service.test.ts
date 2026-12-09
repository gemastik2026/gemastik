import { describe, expect, it, vi } from "vitest";
import type { VerifiedActor } from "@/lib/auth/types";
import { authorizeInstitutionAdmin } from "@/lib/auth/access";
import {
  createInstitutionManagementContext,
  createPlatformManagementContext,
} from "@/lib/resources/management-context";
import { getSkillCollection, getSkillTarget, type SkillQueryPort } from "@/lib/skills/queries";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";

const ACTOR_ID = "10000000-0000-4000-8000-000000000001";
const ALPHA_ID = "10000000-0000-4000-8000-000000000002";
const BETA_ID = "10000000-0000-4000-8000-000000000003";
const PLATFORM_SKILL_ID = "10000000-0000-4000-8000-000000000010";
const ALPHA_SKILL_ID = "10000000-0000-4000-8000-000000000011";
const BETA_SKILL_ID = "10000000-0000-4000-8000-000000000012";

const institutionActor: VerifiedActor = {
  id: ACTOR_ID,
  email: "alpha@example.go.id",
  displayName: "Admin Alpha",
  globalRole: null,
  disabled: false,
  memberships: [
    {
      institutionId: ALPHA_ID,
      institutionSlug: "alpha",
      institutionName: "Dinas Alpha",
      institutionLogoUrl: "",
      institutionStatus: "active",
      membershipStatus: "active",
      role: "institution_admin",
    },
  ],
};

const platformManagement = createPlatformManagementContext({
  ...institutionActor,
  globalRole: "platform_admin",
  memberships: [],
});
const alphaManagement = createInstitutionManagementContext(
  {
    actor: institutionActor,
    membership: authorizeInstitutionAdmin(institutionActor, "alpha"),
  },
  "alpha",
);

const platformOwner = {
  ownerScope: "platform" as const,
  institutionId: null,
  institutionSlug: null,
  institutionName: null,
  institutionStatus: null,
};
const alphaOwner = {
  ownerScope: "institution" as const,
  institutionId: ALPHA_ID,
  institutionSlug: "alpha",
  institutionName: "Dinas Alpha",
  institutionStatus: "active" as const,
};
const betaOwner = {
  ownerScope: "institution" as const,
  institutionId: BETA_ID,
  institutionSlug: "beta",
  institutionName: "Dinas Beta",
  institutionStatus: "inactive" as const,
};

function skill(
  id: string,
  name: string,
  owner: typeof platformOwner | typeof alphaOwner | typeof betaOwner,
) {
  return {
    id,
    agentId: GLOBAL_AGENT_ID,
    name,
    description: `${name} description`,
    publicationStatus: "published" as const,
    archivedAt: null,
    activePackageRevisionId: "10000000-0000-4000-8000-000000000099",
    lockVersion: 1,
    updatedAt: "2026-08-05T00:00:00.000Z",
    systemRole: null,
    owner,
  };
}

function port(): SkillQueryPort {
  const rows = [
    skill(PLATFORM_SKILL_ID, "Platform Skill", platformOwner),
    skill(ALPHA_SKILL_ID, "Alpha Skill", alphaOwner),
    skill(BETA_SKILL_ID, "Beta Skill", betaOwner),
  ];
  return {
    list: vi.fn(async ({ ownerFilter }) =>
      rows.filter(
        (row) =>
          ownerFilter.kind === "all" ||
          (ownerFilter.kind === "platform" && row.owner.ownerScope === "platform") ||
          (ownerFilter.kind === "institution" &&
            row.owner.institutionId === ownerFilter.institutionId),
      ),
    ),
    findTarget: vi.fn(async (skillId) => rows.find((row) => row.id === skillId) ?? null),
  };
}

describe("owner-aware Skill queries", () => {
  it("returns Platform All with active and inactive owner summaries", async () => {
    const queryPort = port();

    const result = await getSkillCollection(
      {
        management: platformManagement,
        ownerFilter: { kind: "all" },
        cursor: null,
      },
      queryPort,
    );

    expect(result.skills.map((row) => row.owner)).toEqual([platformOwner, alphaOwner, betaOwner]);
    expect(queryPort.list).toHaveBeenCalledWith(
      expect.objectContaining({
        ownerFilter: { kind: "all" },
      }),
    );
  });

  it.each([
    [{ kind: "platform" } as const, [PLATFORM_SKILL_ID]],
    [{ kind: "institution", institutionId: BETA_ID } as const, [BETA_SKILL_ID]],
  ])("applies Platform owner filter before returning rows", async (ownerFilter, expectedIds) => {
    const result = await getSkillCollection(
      {
        management: platformManagement,
        ownerFilter,
        cursor: null,
      },
      port(),
    );

    expect(result.skills.map((row) => row.id)).toEqual(expectedIds);
  });

  it("forces workspace collection to its verified institution", async () => {
    const queryPort = port();

    const result = await getSkillCollection(
      {
        management: alphaManagement,
        ownerFilter: { kind: "all" },
        cursor: null,
      },
      queryPort,
    );

    expect(result.skills.map((row) => row.id)).toEqual([ALPHA_SKILL_ID]);
    expect(queryPort.list).toHaveBeenCalledWith(
      expect.objectContaining({
        ownerFilter: { kind: "institution", institutionId: ALPHA_ID },
      }),
    );
  });

  it("resolves the actual target owner for Platform mutation", async () => {
    await expect(
      getSkillTarget(
        {
          management: platformManagement,
          skillId: BETA_SKILL_ID,
        },
        port(),
      ),
    ).resolves.toMatchObject({
      targetScope: {
        kind: "institution",
        institutionId: BETA_ID,
        institutionSlug: "beta",
      },
      skill: { owner: betaOwner },
    });
  });

  it("returns the same not-found error for a foreign workspace target", async () => {
    await expect(
      getSkillTarget(
        {
          management: alphaManagement,
          skillId: BETA_SKILL_ID,
        },
        port(),
      ),
    ).rejects.toThrow("RESOURCE_NOT_FOUND");
  });
});
