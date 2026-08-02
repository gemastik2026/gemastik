import "server-only";
import { cache } from "react";
import { redirect } from "next/navigation";
import { createServerSupabase } from "@/lib/supabase/server";
import { institutionLogoUrl } from "@/lib/institutions/logo";
import type { VerifiedActor, VerifiedMembership } from "./types";

export type InstitutionAdminMembership = VerifiedMembership & {
  role: "institution_admin";
};

export type AuthorizedInstitutionAdmin = {
  actor: VerifiedActor;
  membership: InstitutionAdminMembership;
};

export function authorizePlatform(actor: VerifiedActor) {
  if (actor.disabled || actor.globalRole !== "platform_admin") {
    throw new Error("platform_admin required");
  }
  return actor;
}

export function authorizeWorkspace(
  actor: VerifiedActor,
  slug: string,
): VerifiedMembership {
  if (actor.disabled) throw new Error("profile disabled");
  const membership = actor.memberships.find(
    (item) => item.institutionSlug === slug,
  );
  if (!membership) throw new Error("institution membership required");
  if (membership.institutionStatus !== "active") {
    throw new Error("institution inactive");
  }
  if (membership.membershipStatus !== "active") {
    throw new Error("membership inactive");
  }
  return membership;
}

export function authorizeInstitutionAdmin(
  actor: VerifiedActor,
  slug: string,
): InstitutionAdminMembership {
  const membership = authorizeWorkspace(actor, slug);
  if (membership.role !== "institution_admin") {
    throw new Error("institution_admin required (institution admin required)");
  }
  return membership as InstitutionAdminMembership;
}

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
