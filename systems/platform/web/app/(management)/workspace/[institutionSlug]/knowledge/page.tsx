import { addSourceAction, createFileBatchAction } from "./actions";
import { KnowledgeIntakeQueue } from "@/components/knowledge/knowledge-intake-queue";
import { KnowledgeItemCollection } from "@/components/knowledge/knowledge-item-collection";
import { AddSourceSurface } from "@/components/knowledge/add-source-surface";
import { CursorPagination } from "@/components/admin/cursor-pagination";
import { PageHeader } from "@/components/admin/page-header";
import { PageState } from "@/components/admin/page-state";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { hrefWithQuery } from "@/lib/management/query";
import { getKnowledgeItemCounts, getKnowledgeItems, parseKnowledgeItemsQuery } from "@/lib/knowledge/queries";
import { getKnowledgeIntakeQueue } from "@/lib/knowledge/service";
import { requireInstitutionAdmin } from "@/lib/auth/access";
import { createWorkspaceKnowledgeContext } from "@/lib/knowledge/context";

const publicationOptions = [
  { value: "all", label: "Semua status" },
  { value: "published", label: "Published" },
  { value: "unpublished", label: "Unpublished" },
] as const;

const countChips = [
  { value: "published", label: "Published" },
  { value: "unpublished", label: "Unpublished" },
] as const;

export default async function KnowledgePage({ params, searchParams }: {
  params: Promise<{ institutionSlug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ institutionSlug }, raw] = await Promise.all([params, searchParams]);
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  const context = createWorkspaceKnowledgeContext({ actor, membership }, institutionSlug);
  const query = parseKnowledgeItemsQuery(raw);
  const [intake, page, counts] = await Promise.all([
    getKnowledgeIntakeQueue(context),
    getKnowledgeItems({ spaceId: "global", status: query.status, cursor: query.cursor }),
    getKnowledgeItemCounts("global"),
  ]);
  const pathname = `/workspace/${institutionSlug}/knowledge`;
  const current = { status: query.status ?? undefined, cursor: query.cursor ?? undefined };
  return <div className="flex flex-col gap-6">
    <PageHeader title="Knowledge Items" description="Konten terindeks dan status publikasinya. Gunakan Web Scraping untuk sumber dari situs web." action={<AddSourceSurface onSubmit={addSourceAction.bind(null, institutionSlug)} onBatchSubmit={createFileBatchAction.bind(null, institutionSlug)} />} />
    <form method="get" className="management-frame--wide flex flex-col gap-3 rounded-[20px] border border-border p-4 lg:flex-row lg:items-end">
      <div className="flex flex-col gap-1.5 text-sm font-medium">
        <label htmlFor="knowledge-publication">Status publikasi</label>
        <Select name="status" defaultValue={query.status ?? "all"}>
          <SelectTrigger id="knowledge-publication" className="w-44"><SelectValue /></SelectTrigger>
          <SelectContent><SelectGroup>{publicationOptions.map((opt) => <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>)}</SelectGroup></SelectContent>
        </Select>
      </div>
      <Button type="submit" variant="outline">Terapkan</Button>
    </form>
    <div role="group" aria-label="Jumlah Knowledge Items" className="flex flex-wrap gap-2">
      {countChips.map((chip) => (
        <a
          key={chip.value}
          href={hrefWithQuery(pathname, current, { status: chip.value === query.status ? null : chip.value, cursor: null })}
          className={`inline-flex h-7 items-center gap-1.5 rounded-full border border-input px-3 text-sm font-medium transition-colors ${
            chip.value === query.status ? "border-primary bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted hover:text-foreground"
          }`}
          aria-current={chip.value === query.status ? "true" : undefined}
        >
          {chip.label} {counts[chip.value]}
        </a>
      ))}
    </div>
    <KnowledgeIntakeQueue institutionSlug={institutionSlug} items={intake} />
    {page.items.length
      ? <KnowledgeItemCollection institutionSlug={institutionSlug} items={page.items} />
      : <PageState kind={query.status ? "filtered-empty" : "empty"} title={query.status ? "Tidak ada Knowledge Items" : "Belum ada Knowledge Items"} description={query.status ? "Ubah filter publikasi untuk melihat item lain." : "Indeks sumber terlebih dahulu untuk melihatnya di sini."} />}
    <CursorPagination
      previousHref={page.previousCursor ? hrefWithQuery(pathname, current, { cursor: page.previousCursor }) : null}
      nextHref={page.nextCursor ? hrefWithQuery(pathname, current, { cursor: page.nextCursor }) : null}
    />
  </div>;
}
