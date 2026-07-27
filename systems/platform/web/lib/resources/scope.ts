import { z } from "zod";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";

export type ResourceOwnerScope = "platform" | "institution";
export type ResourceScope =
  | { kind: "platform" }
  | { kind: "institution"; institutionId: string; institutionSlug: string };

export type ScopeColumns = {
  ownerScope: ResourceOwnerScope;
  institutionId: string | null;
};

const uuid = z.uuid();
const slug = z.string().trim().min(1).max(120);

export function platformScope(): ResourceScope {
  return { kind: "platform" };
}

export function institutionScope(input: {
  institutionId: string;
  institutionSlug: string;
}): ResourceScope {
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
    ? "/platform" as const
    : `/workspace/${scope.institutionSlug}` as const;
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
  actorId: string;
  scope: ResourceScope;
  agentId: typeof GLOBAL_AGENT_ID;
};
