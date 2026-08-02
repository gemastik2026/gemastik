import { redirect } from "next/navigation";
import { requireInstitutionAdmin } from "@/lib/auth/access";

type LegacyProps = { params: Promise<{ institutionSlug: string }> };

export default async function LegacyWebScrapingRoute({ params }: LegacyProps) {
  const { institutionSlug } = await params;
  await requireInstitutionAdmin(institutionSlug);
  redirect(`/workspace/${institutionSlug}/knowledge/web-scraping`);
}
