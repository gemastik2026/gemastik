import { requireInstitutionAdmin } from "@/lib/auth/access";
import { RunDetail } from "@/components/web-scraping/run-detail";
import { cancelRunAction } from "../../actions";

export default async function RunDetailPage({ params }: {
  params: Promise<{ institutionSlug: string; runId: string }>;
}) {
  const { institutionSlug } = await params;
  await requireInstitutionAdmin(institutionSlug);

  return <div className="flex flex-col gap-6">
    <RunDetail
      run={{ id: "", state: "completed", totalItems: 0, failedItems: 0 }}
      items={[]}
      onCancel={async (id) => {
        "use server";
        await cancelRunAction(institutionSlug, id);
      }}
    />
  </div>;
}
