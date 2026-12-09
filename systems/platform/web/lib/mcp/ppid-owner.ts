import type { ManagementActorContext } from "@/lib/resources/management-context";
import { isTrustedManagementActorContext } from "@/lib/resources/management-context";

export const PPID_INSTITUTION_SLUG = "ppid" as const;

export function assertPpidInstitutionSlug(slug: string): void {
  if (slug !== PPID_INSTITUTION_SLUG) {
    throw new Error("PPID_MCP_OWNER_INVALID");
  }
}

export function assertPpidMcpOwner(
  management: ManagementActorContext,
  institutionId?: string,
): void {
  if (!isTrustedManagementActorContext(management)) {
    throw new Error("PPID_MCP_OWNER_INVALID");
  }

  if (
    management.kind !== "institution_admin" ||
    management.scope.institutionSlug !== PPID_INSTITUTION_SLUG ||
    (institutionId !== undefined && management.scope.institutionId !== institutionId)
  ) {
    throw new Error("PPID_MCP_OWNER_INVALID");
  }
}
