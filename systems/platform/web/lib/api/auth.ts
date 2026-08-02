import "server-only";
import {
  authorizeInstitutionAdmin,
  getVerifiedActor,
  type AuthorizedInstitutionAdmin,
} from "@/lib/auth/access";
import { ApiRequestError } from "@/lib/api/request";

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
