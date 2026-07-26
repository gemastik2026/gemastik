import "server-only";

import { createAdminSupabase } from "@/lib/supabase/admin";

export const DEFAULT_INSTITUTION_LOGO = "/images/pemkab-logo.png";
export const INSTITUTION_LOGO_BUCKET = "institution-logos";

export function institutionLogoUrl(logoPath: string | null | undefined) {
  if (!logoPath) return DEFAULT_INSTITUTION_LOGO;
  return createAdminSupabase()
    .storage
    .from(INSTITUTION_LOGO_BUCKET)
    .getPublicUrl(logoPath)
    .data.publicUrl;
}
