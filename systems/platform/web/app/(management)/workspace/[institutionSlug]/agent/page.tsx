import { createAgentAction } from "./actions";
import { AgentCollection } from "@/components/agents/agent-collection";
import { CollectionToolbar } from "@/components/admin/collection-toolbar";
import { CursorPagination } from "@/components/admin/cursor-pagination";
import { PageHeader } from "@/components/admin/page-header";
import { PageState } from "@/components/admin/page-state";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { getAgentCollection, parseAgentCollectionQuery } from "@/lib/agents/queries";
import { requireInstitutionAdmin } from "@/lib/auth/access";
import { hrefWithQuery } from "@/lib/management/query";

export default async function AgentListPage({ params, searchParams }: {
  params: Promise<{ institutionSlug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ institutionSlug }, raw] = await Promise.all([params, searchParams]);
  const { membership } = await requireInstitutionAdmin(institutionSlug);
  const query = parseAgentCollectionQuery(raw);
  const page = await getAgentCollection(membership.institutionId, query);
  const pathname = `/workspace/${institutionSlug}/agent`;
  const current = { search: query.search, status: query.status };
  return <div className="flex flex-col gap-6">
    <PageHeader wide title="Agent & Skill" description="Kelola setiap agent, versi aktif, keahlian, sumber, dan skenario uji." action={<form action={createAgentAction.bind(null, institutionSlug)}><Button type="submit">Buat agent</Button></form>} />
    <CollectionToolbar search={query.search} searchLabel="Cari nama atau deskripsi agent" filters={<div className="flex flex-col gap-1.5 text-sm font-medium"><label htmlFor="agent-status">Status</label><Select name="status" defaultValue={query.status ?? "all"}><SelectTrigger id="agent-status" className="w-44"><SelectValue /></SelectTrigger><SelectContent><SelectGroup><SelectItem value="all">Semua status</SelectItem><SelectItem value="draft">Draft</SelectItem><SelectItem value="published">Dipublikasikan</SelectItem></SelectGroup></SelectContent></Select></div>} />
    {page.items.length
      ? <AgentCollection institutionSlug={institutionSlug} items={page.items} />
      : <PageState kind={query.search || query.status ? "filtered-empty" : "empty"} title={query.search || query.status ? "Tidak ada agent yang cocok" : "Belum ada agent"} description={query.search || query.status ? "Ubah search atau status untuk melihat agent lain." : "Buat agent untuk mulai menyusun konfigurasi layanan."} />}
    <CursorPagination
      previousHref={page.previousCursor ? hrefWithQuery(pathname, current, { cursor: page.previousCursor }) : null}
      nextHref={page.nextCursor ? hrefWithQuery(pathname, current, { cursor: page.nextCursor }) : null}
    />
  </div>;
}
