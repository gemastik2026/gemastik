import type { SkillPublicationStatus, SkillCollectionFilter, SkillLifecycleState } from "./types";
export type { SkillPublicationStatus, SkillCollectionFilter, SkillLifecycleState };

export type LifecycleTransition =
  | "publish"
  | "unpublish"
  | "archive"
  | "restore";

export class SkillLifecycleTransitionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SkillLifecycleTransitionError";
    Object.setPrototypeOf(this, SkillLifecycleTransitionError.prototype);
  }
}

export function nextLifecycleState(
  current: SkillLifecycleState,
  transition: LifecycleTransition,
): SkillLifecycleState {
  switch (transition) {
    case "publish":
      if (current.archivedAt !== null) {
        throw new SkillLifecycleTransitionError("Cannot publish an archived skill");
      }
      return { publicationStatus: "published", archivedAt: null };
    case "unpublish":
      return { publicationStatus: "unpublished", archivedAt: current.archivedAt };
    case "archive":
      return { publicationStatus: "unpublished", archivedAt: new Date().toISOString() };
    case "restore":
      if (current.archivedAt === null) {
        throw new SkillLifecycleTransitionError("Cannot restore a non-archived skill");
      }
      return { publicationStatus: "unpublished", archivedAt: null };
  }
}

export function skillMatchesFilter(
  skill: SkillLifecycleState,
  filter: SkillCollectionFilter,
): boolean {
  switch (filter) {
    case "all":
      return true;
    case "published":
      return skill.publicationStatus === "published";
    case "unpublished":
      return skill.publicationStatus === "unpublished" && skill.archivedAt === null;
    case "archived":
      return skill.archivedAt !== null;
  }
}
