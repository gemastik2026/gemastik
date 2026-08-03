import "server-only";

import { authorizePlatform, authorizeWorkspace, getVerifiedActor } from "@/lib/auth/access";
import { GLOBAL_AGENT_ID } from "@/lib/agents/global-agent";
import { institutionScope, platformScope, type ResourceScope } from "@/lib/resources/scope";

export type CreatorScopeClaim =
  | { kind: "platform" }
  | { kind: "workspace"; institutionSlug: string };

export type CreatorActorContext = {
  actorId: string;
  scope: ResourceScope;
  agentId: typeof GLOBAL_AGENT_ID;
};

export type CreatorAuthErrorCode =
  | "CREATOR_AUTH_REQUIRED"
  | "CREATOR_AUTH_PROFILE_DISABLED"
  | "CREATOR_AUTH_PLATFORM_REQUIRED"
  | "CREATOR_AUTH_WORKSPACE_REQUIRED"
  | "CREATOR_AUTH_WORKSPACE_INACTIVE";

export class CreatorAuthError extends Error {
  constructor(
    readonly code: CreatorAuthErrorCode,
    message = code,
  ) {
    super(message);
    this.name = "CreatorAuthError";
  }
}

export function creatorAuthErrorStatus(code: CreatorAuthError["code"]): number {
  return code === "CREATOR_AUTH_REQUIRED" ? 401 : 403;
}

export async function resolveCreatorActor(
  claim: CreatorScopeClaim,
): Promise<CreatorActorContext> {
  const actor = await getVerifiedActor();
  if (!actor) throw new CreatorAuthError("CREATOR_AUTH_REQUIRED");
  if (actor.disabled) throw new CreatorAuthError("CREATOR_AUTH_PROFILE_DISABLED");

  if (claim.kind === "platform") {
    try {
      authorizePlatform(actor);
    } catch {
      throw new CreatorAuthError("CREATOR_AUTH_PLATFORM_REQUIRED");
    }
    return { actorId: actor.id, scope: platformScope(), agentId: GLOBAL_AGENT_ID };
  }

  let membership;
  try {
    membership = authorizeWorkspace(actor, claim.institutionSlug);
  } catch (error) {
    // authorizeWorkspace (lib/auth/access.ts) encodes the reason in the
    // thrown message: "institution inactive" / "membership inactive" mean the
    // workspace exists but is blocked, while missing membership or a disabled
    // profile mean the workspace is simply unavailable. The string match is
    // defensive: if the message contract ever drifts, the default below still
    // refuses the request instead of granting access.
    const message = error instanceof Error ? error.message : "";
    const inactive = message === "institution inactive" || message === "membership inactive";
    throw new CreatorAuthError(
      inactive ? "CREATOR_AUTH_WORKSPACE_INACTIVE" : "CREATOR_AUTH_WORKSPACE_REQUIRED",
    );
  }

  return {
    actorId: actor.id,
    scope: institutionScope({
      institutionId: membership.institutionId,
      institutionSlug: claim.institutionSlug,
    }),
    agentId: GLOBAL_AGENT_ID,
  };
}
