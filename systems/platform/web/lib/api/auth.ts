import "server-only";
import {
  authorizeInstitutionAdmin,
  authorizePlatform,
  getVerifiedActor,
  type AuthorizedInstitutionAdmin,
} from "@/lib/auth/access";
import type { VerifiedActor } from "@/lib/auth/types";
import { ApiRequestError } from "@/lib/api/request";

export async function requireApiPlatformAdmin(): Promise<VerifiedActor> {
  const actor = await getVerifiedActor();
  if (!actor) throw new ApiRequestError(401, "UNAUTHENTICATED");
  try {
    return authorizePlatform(actor);
  } catch {
    throw new ApiRequestError(403, "PLATFORM_ADMIN_REQUIRED");
  }
}

export async function requireApiInstitutionAdmin(
  slug: string,
): Promise<AuthorizedInstitutionAdmin> {
  const actor = await getVerifiedActor();
  if (!actor) throw new ApiRequestError(401, "UNAUTHENTICATED");
  try {
    return { actor, membership: authorizeInstitutionAdmin(actor, slug) };
  } catch {
    throw new ApiRequestError(403, "INSTITUTION_ADMIN_REQUIRED");
  }
}
