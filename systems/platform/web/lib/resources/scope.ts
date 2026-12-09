import { z } from "zod";
import { type GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";
import type { ManagementActorContext } from "@/lib/resources/management-context";
import type { ResourceOwnerSummary } from "@/lib/resources/management-context";

export type ResourceOwnerScope = "platform" | "institution";
export type PlatformResourceScope = { kind: "platform" };
export type InstitutionResourceScope = {
  kind: "institution";
  institutionId: string;
  institutionSlug: string;
};
export type ResourceScope = PlatformResourceScope | InstitutionResourceScope;

export type ScopeColumns = {
  ownerScope: ResourceOwnerScope;
  institutionId: string | null;
};

const uuid = z.uuid();
const slug = z.string().trim().min(1).max(120);

export function platformScope(): PlatformResourceScope {
  return { kind: "platform" };
}

export function institutionScope(input: {
  institutionId: string;
  institutionSlug: string;
}): InstitutionResourceScope {
  return {
    kind: "institution",
    institutionId: uuid.parse(input.institutionId),
    institutionSlug: slug.parse(input.institutionSlug),
  };
}

export function scopeColumns(scope: ResourceScope): ScopeColumns {
  return scope.kind === "platform"
    ? { ownerScope: "platform", institutionId: null }
    : { ownerScope: "institution", institutionId: scope.institutionId };
}

export function scopeBasePath(scope: ResourceScope) {
  return scope.kind === "platform"
    ? ("/platform" as const)
    : (`/workspace/${scope.institutionSlug}` as const);
}

export function skillStorageKey(
  scope: ResourceScope,
  input: { skillId: string; revisionId: string; fileChecksum: string },
) {
  const prefix = scope.kind === "platform" ? "platform" : scope.institutionId;
  return `${prefix}/${input.skillId}/${input.revisionId}/${input.fileChecksum}`;
}

export function qualifiedMcpToolName(scope: ResourceScope, toolName: string) {
  const namespace = scope.kind === "platform" ? "platform" : scope.institutionSlug;
  return `${namespace}/${toolName}`;
}

export type SkillMutationContext = {
  management: ManagementActorContext;
  targetScope: ResourceScope;
  agentId: typeof GLOBAL_AGENT_ID;
};

/** Converts a resolved resource owner into its storage scope. Returns null
 * when the owner is incomplete (missing institution identifiers), in which
 * case callers should fall back to Platform-only revalidation. */
export function resourceScopeFromOwner(owner: ResourceOwnerSummary): ResourceScope | null {
  if (owner.ownerScope === "platform") return { kind: "platform" };
  if (!owner.institutionId || !owner.institutionSlug) return null;
  return {
    kind: "institution",
    institutionId: owner.institutionId,
    institutionSlug: owner.institutionSlug,
  };
}
