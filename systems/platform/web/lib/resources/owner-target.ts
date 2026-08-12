import "server-only";

import { z } from "zod";
import { authorizePlatform } from "@/lib/auth/authorization";
import type { VerifiedActor } from "@/lib/auth/types";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { institutionScope, platformScope, type ResourceScope } from "./scope";

export type PlatformOwnerRequest =
  | { kind: "platform" }
  | { kind: "institution"; institutionId: string };

type LoadedInstitution = {
  id: string;
  slug: string;
  status: "active" | "inactive";
};

export type PlatformOwnerTargetDependencies = {
  loadInstitution: (institutionId: string) => Promise<LoadedInstitution | null>;
};

export class PlatformOwnerTargetError extends Error {
  readonly code: "PLATFORM_OWNER_INVALID" | "PLATFORM_OWNER_INACTIVE";

  constructor(
    code: "PLATFORM_OWNER_INVALID" | "PLATFORM_OWNER_INACTIVE",
    message: string,
  ) {
    super(message);
    this.name = "PlatformOwnerTargetError";
    this.code = code;
  }
}

const ownerRequestSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("platform") }),
  z.object({ kind: z.literal("institution"), institutionId: z.uuid() }),
]);

const defaultDependencies: PlatformOwnerTargetDependencies = {
  async loadInstitution(institutionId) {
    const { data, error } = await createAdminSupabase()
      .from("institutions")
      .select("id,slug,status")
      .eq("id", institutionId)
      .maybeSingle();
    if (error || !data) return null;
    return data as LoadedInstitution;
  },
};

export async function resolvePlatformOwnerTarget(
  actor: VerifiedActor,
  request: unknown,
  dependencies: PlatformOwnerTargetDependencies = defaultDependencies,
): Promise<ResourceScope> {
  authorizePlatform(actor);

  const parsed = ownerRequestSchema.safeParse(request);
  if (!parsed.success) {
    throw new PlatformOwnerTargetError(
      "PLATFORM_OWNER_INVALID",
      "Pemilik resource tidak valid.",
    );
  }

  if (parsed.data.kind === "platform") return platformScope();

  const institution = await dependencies.loadInstitution(parsed.data.institutionId);
  if (!institution || institution.id !== parsed.data.institutionId) {
    throw new PlatformOwnerTargetError(
      "PLATFORM_OWNER_INVALID",
      "Instansi pemilik tidak ditemukan.",
    );
  }
  if (institution.status !== "active") {
    throw new PlatformOwnerTargetError(
      "PLATFORM_OWNER_INACTIVE",
      "Instansi pemilik sedang nonaktif.",
    );
  }

  return institutionScope({
    institutionId: institution.id,
    institutionSlug: institution.slug,
  });
}
