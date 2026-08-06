import "server-only";

import { createSupabaseSkillRepository } from "./repository";
import { createSkillLifecycleService } from "./service";
import { resourceRevalidationPaths } from "@/lib/resources/cache";
import type { SkillMutationContext } from "@/lib/resources/scope";
import { scopeBasePath } from "@/lib/resources/scope";

export type AuthorizedSkillActions = {
  context: SkillMutationContext;
  basePath: string;
};

/** Revalidation paths for a Skill mutation: the Platform collection (and
 * detail) plus, for an institution-owned skill, the actual owner's workspace
 * and the agent page that lists its skills. */
function paths(auth: AuthorizedSkillActions, skillId: string): string[] {
  const portalPaths = resourceRevalidationPaths({
    domain: "skills",
    scope: auth.context.targetScope,
    resourceId: skillId,
  });
  return [...new Set([...portalPaths, `${auth.basePath}/agent`, auth.basePath])];
}

export async function publishSkill(
  auth: AuthorizedSkillActions,
  input: { skillId: string; lockVersion: number },
): Promise<{ status: "success" | "conflict" | "unknown"; pathsToRevalidate: string[] }> {
  const repository = createSupabaseSkillRepository();
  const lifecycle = createSkillLifecycleService(repository);
  const result = await lifecycle.publish(auth.context, input.skillId, input.lockVersion);

  if (result.status !== "success") {
    return { status: result.status, pathsToRevalidate: [] };
  }

  return { status: "success", pathsToRevalidate: paths(auth, input.skillId) };
}

export async function unpublishSkill(
  auth: AuthorizedSkillActions,
  input: { skillId: string; lockVersion: number },
): Promise<{ status: "success" | "conflict" | "unknown"; pathsToRevalidate: string[] }> {
  const repository = createSupabaseSkillRepository();
  const lifecycle = createSkillLifecycleService(repository);
  const result = await lifecycle.unpublish(auth.context, input.skillId, input.lockVersion);

  if (result.status !== "success") {
    return { status: result.status, pathsToRevalidate: [] };
  }

  return { status: "success", pathsToRevalidate: paths(auth, input.skillId) };
}

export async function archiveSkill(
  auth: AuthorizedSkillActions,
  input: { skillId: string; lockVersion: number },
): Promise<{ status: "success" | "conflict" | "unknown"; pathsToRevalidate: string[] }> {
  const repository = createSupabaseSkillRepository();
  const lifecycle = createSkillLifecycleService(repository);
  const result = await lifecycle.archive(auth.context, input.skillId, input.lockVersion);

  if (result.status !== "success") {
    return { status: result.status, pathsToRevalidate: [] };
  }

  return { status: "success", pathsToRevalidate: paths(auth, input.skillId) };
}

export async function restoreSkill(
  auth: AuthorizedSkillActions,
  input: { skillId: string; lockVersion: number },
): Promise<{ status: "success" | "conflict" | "unknown"; pathsToRevalidate: string[] }> {
  const repository = createSupabaseSkillRepository();
  const lifecycle = createSkillLifecycleService(repository);
  const result = await lifecycle.restore(auth.context, input.skillId, input.lockVersion);

  if (result.status !== "success") {
    return { status: result.status, pathsToRevalidate: [] };
  }

  return { status: "success", pathsToRevalidate: paths(auth, input.skillId) };
}

export async function duplicateSkill(
  auth: AuthorizedSkillActions,
  input: { skillId: string; lockVersion: number; name: string },
): Promise<{ status: "success" | "conflict" | "unknown"; pathsToRevalidate: string[] }> {
  const repository = createSupabaseSkillRepository();
  const lifecycle = createSkillLifecycleService(repository);
  const result = await lifecycle.duplicate(auth.context, input.skillId, { name: input.name });

  if (result.status !== "success") {
    return { status: result.status, pathsToRevalidate: [] };
  }

  return { status: "success", pathsToRevalidate: paths(auth, input.skillId) };
}

export async function hardDeleteSkill(
  auth: AuthorizedSkillActions,
  input: { skillId: string; lockVersion: number },
): Promise<{ status: "success" | "conflict" | "unknown"; pathsToRevalidate: string[] }> {
  const repository = createSupabaseSkillRepository();
  const lifecycle = createSkillLifecycleService(repository);
  const result = await lifecycle.hardDelete(auth.context, input.skillId, input.lockVersion);

  if (result.status !== "success") {
    return { status: result.status, pathsToRevalidate: [] };
  }

  return { status: "success", pathsToRevalidate: paths(auth, input.skillId) };
}
