import "server-only";
import { cache } from "react";
import { redirect } from "next/navigation";
import { createServerSupabase } from "@/lib/supabase/server";
import { institutionLogoUrl } from "@/lib/institutions/logo";
import type { VerifiedActor } from "./types";
import {
  authorizeInstitutionAdmin,
  authorizePlatform,
} from "./authorization";
import type {
  AuthorizedInstitutionAdmin,
} from "./authorization";
import {
  createInstitutionManagementContext,
  createPlatformManagementContext,
  type InstitutionManagementActorContext,
  type ManagementActorContext,
  type PlatformManagementActorContext,
} from "@/lib/resources/management-context";

export type { ManagementActorContext } from "@/lib/resources/management-context";

export {
  authorizeInstitutionAdmin,
  authorizePlatform,
  authorizeWorkspace,
} from "./authorization";
export type {
  AuthorizedInstitutionAdmin,
  InstitutionAdminMembership,
} from "./authorization";

export const getVerifiedActor = cache(async (): Promise<VerifiedActor | null> => {
  const supabase = await createServerSupabase();
  const { data: claimsData, error: claimsError } = await supabase.auth.getClaims();
  const userId = claimsData?.claims?.sub;
  if (claimsError || !userId) return null;

  const profilePromise = supabase
    .from("profiles")
    .select("id,email,display_name,global_role,disabled_at")
    .eq("id", userId)
    .single();
  const membershipPromise = supabase
    .from("institution_members")
    .select("status,role,institutions!inner(id,slug,name,status,logo_path)")
    .eq("user_id", userId);
  const [
    { data: profile, error: profileError },
    { data: memberships, error: membershipError },
  ] = await Promise.all([profilePromise, membershipPromise]);
  if (profileError || membershipError || !profile || !memberships) return null;

  return {
    id: profile.id,
    email: profile.email,
    displayName: profile.display_name,
    globalRole: profile.global_role,
    disabled: profile.disabled_at !== null,
    memberships: memberships.map(({ status, role, institutions }) => ({
      institutionId: institutions.id,
      institutionSlug: institutions.slug,
      institutionName: institutions.name,
      institutionLogoUrl: institutionLogoUrl(institutions.logo_path),
      institutionStatus: institutions.status,
      membershipStatus: status,
      role,
    })),
  };
});

export async function requirePlatformAdmin() {
  const actor = await getVerifiedActor();
  if (!actor) redirect("/login");
  try {
    return authorizePlatform(actor);
  } catch {
    redirect("/login?error=forbidden");
  }
}

export async function requireInstitutionAdmin(slug: string): Promise<AuthorizedInstitutionAdmin> {
  const actor = await getVerifiedActor();
  if (!actor) redirect("/login");
  try {
    return { actor, membership: authorizeInstitutionAdmin(actor, slug) };
  } catch {
    redirect("/login?error=workspace-blocked");
  }
}

export async function requirePlatformManagementContext(): Promise<PlatformManagementActorContext> {
  const actor = await getVerifiedActor();
  if (!actor) redirect("/login");
  try {
    return createPlatformManagementContext(actor);
  } catch {
    redirect("/login?error=forbidden");
  }
}

export async function requireInstitutionManagementContext(
  slug: string,
): Promise<InstitutionManagementActorContext> {
  const authorized = await requireInstitutionAdmin(slug);
  try {
    return createInstitutionManagementContext(authorized, slug);
  } catch {
    redirect("/login?error=workspace-blocked");
  }
}

export const requirePlatformAdminManagementContext = requirePlatformManagementContext;
export const requireInstitutionAdminManagementContext = requireInstitutionManagementContext;
