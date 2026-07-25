import { requireInstitutionAdmin } from "@/lib/auth/access";
import { ConfigurationWizard } from "@/components/web-scraping/configuration-wizard";
import { ScrapingTabs } from "@/components/web-scraping/scraping-tabs";
import { createConfigurationAction } from "../actions";

export default async function NewConfigurationPage({ params }: {
  params: Promise<{ institutionSlug: string }>;
}) {
  const { institutionSlug } = await params;
  await requireInstitutionAdmin(institutionSlug);
  const onSubmit = createConfigurationAction.bind(null, institutionSlug);

  return <div className="flex flex-col gap-6">
    <ScrapingTabs institutionSlug={institutionSlug} active="configurations" />
    <ConfigurationWizard
      configurationsHref={`/workspace/${institutionSlug}/knowledge/web-scraping`}
      onSubmit={onSubmit}
    />
  </div>;
}
