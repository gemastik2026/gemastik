import "server-only";

export const DEFAULT_INSTITUTION_LOGO = "/images/pemkab-logo.png";
export const INSTITUTION_LOGO_BUCKET = "institution-logos";

export function institutionLogoUrl(logoPath: string | null | undefined) {
  if (!logoPath) return DEFAULT_INSTITUTION_LOGO;
  return `/api/institution-logos?path=${encodeURIComponent(logoPath)}`;
}
