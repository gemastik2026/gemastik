import "server-only";

import type { AuthorizedInstitutionAdmin } from "@/lib/auth/authorization";
import type { VerifiedActor } from "@/lib/auth/types";
import {
  createInstitutionManagementContext,
  createPlatformManagementContext,
  type ManagementActorContext,
} from "@/lib/resources/management-context";
import type { ResourceScope } from "@/lib/resources/scope";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { sourceIdSchema } from "./schema";
import type { KnowledgeRouteDescriptor } from "./types";

export type KnowledgePortal = "platform" | "workspace";

export type KnowledgeSpace = {
  id: string;
  ownerScope: "platform" | "institution";
  institutionId: string | null;
  institutionSlug: string | null;
  institutionName: string | null;
  institutionStatus: "active" | "inactive" | null;
};

export type KnowledgeAuthorizationContext = {
  actorId: string;
  portal: KnowledgePortal;
  management: ManagementActorContext;
  contextInstitutionId: string | null;
  contextInstitutionSlug: string | null;
};

type SpaceRow = {
  id: string;
  owner_scope: "platform" | "institution";
  institution_id: string | null;
};

type InstitutionRow = {
  id: string;
  slug: string;
  name: string;
  status: "active" | "inactive";
};

const trustedKnowledgeContexts = new WeakSet<object>();

function trustedKnowledgeContext(
  context: KnowledgeAuthorizationContext,
): KnowledgeAuthorizationContext {
  const trusted = Object.freeze(context);
  trustedKnowledgeContexts.add(trusted);
  return trusted;
}

export function isTrustedKnowledgeAuthorizationContext(
  context: unknown,
): context is KnowledgeAuthorizationContext {
  return typeof context === "object"
    && context !== null
    && trustedKnowledgeContexts.has(context as KnowledgeAuthorizationContext);
}

function assertTrustedKnowledgeContext(
  context: unknown,
): asserts context is KnowledgeAuthorizationContext {
  if (!isTrustedKnowledgeAuthorizationContext(context)) {
    throw new Error("Knowledge authorization context invalid.");
  }
}

export function createPlatformKnowledgeContext(
  actor: VerifiedActor,
  targetScope: ResourceScope = { kind: "platform" },
): KnowledgeAuthorizationContext {
  const management = createPlatformManagementContext(actor);
  const target = targetScope.kind === "institution" ? targetScope : null;
  return trustedKnowledgeContext({
    actorId: management.actorId,
    portal: "platform",
    management,
    contextInstitutionId: target?.institutionId ?? null,
    contextInstitutionSlug: target?.institutionSlug ?? null,
  });
}

/** Creates a Platform context whose target was resolved by the server-only
 * owner-target resolver. Keeping this named adapter makes cross-owner creates
 * explicit at every route boundary. */
export function createPlatformKnowledgeContextForTarget(
  actor: VerifiedActor,
  targetScope: ResourceScope,
): KnowledgeAuthorizationContext {
  return createPlatformKnowledgeContext(actor, targetScope);
}

export function createWorkspaceKnowledgeContext(
  authorized: AuthorizedInstitutionAdmin,
  institutionSlug: string,
): KnowledgeAuthorizationContext {
  const management = createInstitutionManagementContext(authorized, institutionSlug);
  return trustedKnowledgeContext({
    actorId: management.actorId,
    portal: "workspace",
    management,
    contextInstitutionId: management.scope.institutionId,
    contextInstitutionSlug: management.scope.institutionSlug,
  });
}

/** Service-role bootstrap seam. Callers must already have verified the actor
 * and institution through the bootstrap workflow; it is not exposed to
 * browser/API request adapters. */
export function createSystemKnowledgeContext(input: {
  actorId: string;
  institutionId: string;
  institutionSlug: string;
}): KnowledgeAuthorizationContext {
  const actorId = sourceIdSchema.parse(input.actorId);
  const institutionId = sourceIdSchema.parse(input.institutionId);
  const management = createInstitutionManagementContext({
    actor: {
      id: actorId,
      email: "",
      displayName: null,
      globalRole: null,
      disabled: false,
      memberships: [{
        institutionId,
        institutionSlug: input.institutionSlug,
        institutionName: "",
        institutionLogoUrl: "",
        institutionStatus: "active",
        membershipStatus: "active",
        role: "institution_admin",
      }],
    },
    membership: {
      institutionId,
      institutionSlug: input.institutionSlug,
      institutionName: "",
      institutionLogoUrl: "",
      institutionStatus: "active",
      membershipStatus: "active",
      role: "institution_admin",
    },
  }, input.institutionSlug);
  return trustedKnowledgeContext({
    actorId: management.actorId,
    portal: "workspace",
    management,
    contextInstitutionId: management.scope.institutionId,
    contextInstitutionSlug: management.scope.institutionSlug,
  });
}

/**
 * Bridges the remaining institution-scoped service callers to a context that
 * is derived from the current server session, never from their input claims.
 */
export function createKnowledgeRouteDescriptor(
  context: KnowledgeAuthorizationContext,
): KnowledgeRouteDescriptor {
  if (context.portal === "platform") {
    return {
      portal: "platform",
      basePath: "/platform/knowledge",
      apiBasePath: "/api/platform/knowledge",
      contextInstitutionSlug: null,
    };
  }

  if (!context.contextInstitutionSlug) {
    throw new Error("workspace Knowledge context requires an institution slug");
  }

  return {
    portal: "workspace",
    basePath: `/workspace/${context.contextInstitutionSlug}/knowledge`,
    apiBasePath: `/api/workspaces/${context.contextInstitutionSlug}/knowledge`,
    contextInstitutionSlug: context.contextInstitutionSlug,
  };
}

/** Compares a target Space with the trusted management context. Platform may
 * manage either owner; an institution admin may manage only its own Space. */
export function canManageKnowledgeSpace(
  context: KnowledgeAuthorizationContext,
  space: KnowledgeSpace,
): boolean {
  if (!isTrustedKnowledgeAuthorizationContext(context)) return false;
  return context.management.kind === "platform_admin"
    || (
      space.ownerScope === "institution"
      && space.institutionId === context.management.scope.institutionId
    );
}

/** Storage owner prefix for a Space. There is no global prefix or fallback. */
export function knowledgeOwnerPrefix(space: KnowledgeSpace): string {
  if (space.ownerScope === "platform") return "platform";
  if (!space.institutionId) throw new Error("KNOWLEDGE_SPACE_OWNER_MISSING");
  return space.institutionId;
}

export function knowledgeStoragePath(
  space: KnowledgeSpace,
  sourceId: string,
  suffix: string,
): string {
  return knowledgeOwnerPrefix(space) + "/" + sourceId + "/" + suffix;
}

async function mapSpaceRow(
  supabase: ReturnType<typeof createAdminSupabase>,
  row: SpaceRow,
): Promise<KnowledgeSpace> {
  if (row.owner_scope === "platform") {
    return {
      id: row.id,
      ownerScope: "platform",
      institutionId: null,
      institutionSlug: null,
      institutionName: null,
      institutionStatus: null,
    };
  }
  const institutionId = row.institution_id;
  if (!institutionId) throw new Error("KNOWLEDGE_SPACE_OWNER_MISSING");
  const { data, error } = await supabase.from("institutions")
    .select("id,slug,name,status")
    .eq("id", institutionId)
    .maybeSingle();
  if (error || !data) {
    throw new Error("Ruang pengetahuan tidak dapat dimuat.");
  }
  const institution = data as InstitutionRow;
  return {
    id: row.id,
    ownerScope: "institution",
    institutionId,
    institutionSlug: institution.slug,
    institutionName: institution.name,
    institutionStatus: institution.status,
  };
}

async function loadSpaceById(
  supabase: ReturnType<typeof createAdminSupabase>,
  spaceId: string,
): Promise<KnowledgeSpace | null> {
  const { data, error } = await supabase
    .from("knowledge_spaces")
    .select("id,owner_scope,institution_id")
    .eq("id", spaceId)
    .maybeSingle();
  if (error) throw new Error("Ruang pengetahuan tidak dapat dimuat.");
  if (!data) return null;
  return mapSpaceRow(supabase, data as SpaceRow);
}

/** Loads the Space for the context's scope. Reads may be empty before the
 * first create. Returns null when the Space has not been created yet. */
export async function findKnowledgeSpaceForScope(
  context: KnowledgeAuthorizationContext,
  supabase: ReturnType<typeof createAdminSupabase> = createAdminSupabase(),
): Promise<KnowledgeSpace | null> {
  assertTrustedKnowledgeContext(context);
  if (context.management.kind === "platform_admin") {
    const query = supabase
      .from("knowledge_spaces")
      .select("id,owner_scope,institution_id");
    const scopedQuery = context.contextInstitutionId
      ? query
        .eq("owner_scope", "institution")
        .eq("institution_id", context.contextInstitutionId)
      : query
        .eq("owner_scope", "platform")
        .is("institution_id", null);
    const { data, error } = await scopedQuery.maybeSingle();
    if (error) throw new Error("Ruang pengetahuan tidak dapat dimuat.");
    if (!data) return null;
    return mapSpaceRow(supabase, data as SpaceRow);
  }
  const institutionId = context.management.scope.institutionId;
  const { data, error } = await supabase
    .from("knowledge_spaces")
    .select("id,owner_scope,institution_id")
    .eq("owner_scope", "institution")
    .eq("institution_id", institutionId)
    .maybeSingle();
  if (error) throw new Error("Ruang pengetahuan tidak dapat dimuat.");
  if (!data) return null;
  return mapSpaceRow(supabase, data as SpaceRow);
}

/** Resolves the target Space for a create. Institution creates insert a Space
 * directly and, on the one-institution unique conflict, load the existing
 * Space that a concurrent transaction committed. */
export async function ensureKnowledgeSpaceForCreate(
  context: KnowledgeAuthorizationContext,
  supabase: ReturnType<typeof createAdminSupabase> = createAdminSupabase(),
): Promise<KnowledgeSpace> {
  assertTrustedKnowledgeContext(context);
  if (context.management.kind === "platform_admin") {
    const existing = await findKnowledgeSpaceForScope(context, supabase);
    if (existing) return existing;

    if (!context.contextInstitutionId) {
      throw new Error("PLATFORM_KNOWLEDGE_SPACE_NOT_FOUND");
    }

    const { data: created, error } = await supabase
      .from("knowledge_spaces")
      .insert({ owner_scope: "institution", institution_id: context.contextInstitutionId })
      .select("id,owner_scope,institution_id")
      .single();
    if (error || !created) {
      if (error?.code === "23505") {
        const loaded = await findKnowledgeSpaceForScope(context, supabase);
        if (loaded) return loaded;
      }
      throw new Error("Ruang pengetahuan tidak dapat dibuat.");
    }
    return mapSpaceRow(supabase, created as SpaceRow);
  }

  const existing = await findKnowledgeSpaceForScope(context, supabase);
  if (existing) return existing;

  const institutionId = context.management.scope.institutionId;
  const { data: created, error } = await supabase
    .from("knowledge_spaces")
    .insert({ owner_scope: "institution", institution_id: institutionId })
    .select("id,owner_scope,institution_id")
    .single();
  if (error || !created) {
    if (error?.code === "23505") {
      const loaded = await findKnowledgeSpaceForScope(context, supabase);
      if (loaded) return loaded;
    }
    throw new Error("Ruang pengetahuan tidak dapat dibuat.");
  }
  return mapSpaceRow(supabase, created as SpaceRow);
}

/** Loads a Space by its id without authorization. Returns null when missing. */
export async function loadKnowledgeSpaceById(
  supabase: ReturnType<typeof createAdminSupabase>,
  spaceId: string,
): Promise<KnowledgeSpace | null> {
  return loadSpaceById(supabase, spaceId);
}

/** Loads the Space for a target source and authorizes the context against it.
 * Missing and foreign targets both return not-found so their identity is not
 * leaked. */
export async function loadKnowledgeSpaceForResource(
  input: {
    context: KnowledgeAuthorizationContext;
    sourceId: string;
  },
  supabase: ReturnType<typeof createAdminSupabase> = createAdminSupabase(),
): Promise<KnowledgeSpace> {
  assertTrustedKnowledgeContext(input.context);
  const sourceId = sourceIdSchema.parse(input.sourceId);
  const { data: source, error } = await supabase
    .from("knowledge_sources")
    .select("id,knowledge_space_id")
    .eq("id", sourceId)
    .maybeSingle();
  if (error || !source || !source.knowledge_space_id) {
    throw new Error("Sumber tidak ditemukan.");
  }
  const space = await loadSpaceById(supabase, source.knowledge_space_id);
  if (!space || !canManageKnowledgeSpace(input.context, space)) {
    throw new Error("Sumber tidak ditemukan.");
  }
  return space;
}
