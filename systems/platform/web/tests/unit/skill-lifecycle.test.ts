import { describe, expect, it } from "vitest";
import {
  nextLifecycleState,
  skillMatchesFilter,
  SkillLifecycleTransitionError,
  type SkillLifecycleState,
} from "@/lib/skills/lifecycle";

const unpublished: SkillLifecycleState = {
  publicationStatus: "unpublished",
  archivedAt: null,
};

const published: SkillLifecycleState = {
  publicationStatus: "published",
  archivedAt: null,
};

describe("Skill lifecycle", () => {
  it("archives atomically as unpublished", () => {
    expect(nextLifecycleState(published, "archive")).toEqual({
      publicationStatus: "unpublished",
      archivedAt: expect.any(String),
    });
  });

  it("restores as unpublished", () => {
    expect(
      nextLifecycleState(
        { publicationStatus: "unpublished", archivedAt: "2026-07-26T00:00:00.000Z" },
        "restore",
      ),
    ).toEqual({ publicationStatus: "unpublished", archivedAt: null });
  });

  it.each([
    ["published", true],
    ["unpublished", false],
    ["archived", false],
  ] as const)("matches %s independently", (filter, expected) => {
    expect(skillMatchesFilter(published, filter)).toBe(expected);
  });

  it("throws on publishing an archived skill", () => {
    const archived: SkillLifecycleState = {
      publicationStatus: "unpublished",
      archivedAt: "2026-07-26T00:00:00.000Z",
    };
    expect(() => nextLifecycleState(archived, "publish")).toThrow(SkillLifecycleTransitionError);
  });

  it("throws on restoring a non-archived skill", () => {
    expect(() => nextLifecycleState(published, "restore")).toThrow(SkillLifecycleTransitionError);
  });

  it("publishes from unpublished", () => {
    expect(nextLifecycleState(unpublished, "publish")).toEqual({
      publicationStatus: "published",
      archivedAt: null,
    });
  });

  it("unpublishes from published", () => {
    expect(nextLifecycleState(published, "unpublish")).toEqual({
      publicationStatus: "unpublished",
      archivedAt: null,
    });
  });

  it.each([
    ["published", true],
    ["unpublished", true],
    ["archived", true],
  ] as const)("matches filter 'all' for %s state", (_, expectMatch) => {
    const state: SkillLifecycleState = {
      publicationStatus: _ === "published" ? "published" : "unpublished",
      archivedAt: _ === "archived" ? "2026-07-26T00:00:00.000Z" : null,
    };
    expect(skillMatchesFilter(state, "all")).toBe(expectMatch);
  });
});
