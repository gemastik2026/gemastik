import "server-only";
import { cache } from "react";
import { redirect } from "next/navigation";
import { z } from "zod";
import { apiServerRequestData } from "@/lib/api/parsed-request";
import { institutionLogoUrl } from "@/lib/institutions/logo";
import type { VerifiedActor } from "./types";
import { authorizeInstitutionAdmin, authorizePlatform } from "./authorization";
import type { AuthorizedInstitutionAdmin } from "./authorization";
import {
  createInstitutionManagementContext,
  createPlatformManagementContext,
  type InstitutionManagementActorContext,
  type PlatformManagementActorContext,
} from "@/lib/resources/management-context";

export type { ManagementActorContext } from "@/lib/resources/management-context";

export { authorizeInstitutionAdmin, authorizePlatform, authorizeWorkspace } from "./authorization";
export type { AuthorizedInstitutionAdmin, InstitutionAdminMembership } from "./authorization";

type SessionResponse = {
  user: {
    userId: string;
    email: string;
    displayName: string | null;
    globalRole: "platform_admin" | null;
    disabled: boolean;
    memberships: Array<{
      institutionId: string;
      institutionSlug: string;
      institutionName: string;
      institutionLogoPath?: string | null | undefined;
      institutionStatus: "active" | "inactive";
      membershipStatus: "active" | "inactive";
      role: string;
    }>;
  };
};

const sessionResponseSchema: z.ZodType<SessionResponse> = z.object({
  user: z.object({
    userId: z.string(),
    email: z.string(),
    displayName: z.string().nullable(),
    globalRole: z.enum(["platform_admin"]).nullable(),
    disabled: z.boolean(),
    memberships: z.array(
      z.object({
        institutionId: z.string(),
        institutionSlug: z.string(),
        institutionName: z.string(),
        institutionLogoPath: z.string().nullable().optional(),
        institutionStatus: z.enum(["active", "inactive"]),
        membershipStatus: z.enum(["active", "inactive"]),
        role: z.string(),
      }),
    ),
  }),
});

export const getVerifiedActor = cache(async (): Promise<VerifiedActor | null> => {
  const result = await apiServerRequestData("/api/auth/session", sessionResponseSchema);
  if (!result.ok || !result.data?.user) return null;
  const user = result.data.user;
  return {
    id: user.userId,
    email: user.email,
    displayName: user.displayName,
    globalRole: user.globalRole,
    disabled: user.disabled,
    memberships: user.memberships.map((membership) => ({
      institutionId: membership.institutionId,
      institutionSlug: membership.institutionSlug,
      institutionName: membership.institutionName,
      institutionLogoUrl: institutionLogoUrl(membership.institutionLogoPath),
      institutionStatus: membership.institutionStatus,
      membershipStatus: membership.membershipStatus,
      role: membership.role,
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
