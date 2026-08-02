import { addSourceAction, createFileBatchAction } from "./actions";
import { KnowledgeCollection } from "@/components/knowledge/knowledge-collection";
import { AddSourceSurface } from "@/components/knowledge/add-source-surface";
import { CollectionToolbar } from "@/components/admin/collection-toolbar";
import { CursorPagination } from "@/components/admin/cursor-pagination";
import { PageHeader } from "@/components/admin/page-header";
import { PageState } from "@/components/admin/page-state";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { hrefWithQuery } from "@/lib/management/query";
import { getKnowledgeCollection, parseKnowledgeCollectionQuery } from "@/lib/knowledge/queries";
import { requireInstitutionAdmin } from "@/lib/auth/access";

const kindOptions = [
  { value: "all", label: "Semua tipe" },
  { value: "file", label: "File" },
  { value: "text", label: "Teks" },
  { value: "url", label: "URL" },
  { value: "web", label: "Web" },
] as const;

const statusOptions = [
  { value: "all", label: "Semua status" },
  { value: "uploaded", label: "Terunggah" },
  { value: "parsing", label: "Memparsing" },
  { value: "awaiting_review", label: "Menunggu Review" },
  { value: "rejected", label: "Ditolak" },
  { value: "approved", label: "Disetujui" },
  { value: "indexing", label: "Mengindeks" },
  { value: "ready", label: "Siap" },
  { value: "parse_failed", label: "Gagal Parse" },
  { value: "index_failed", label: "Gagal Indeks" },
  { value: "pending", label: "Menunggu" },
  { value: "processing", label: "Diproses" },
  { value: "failed", label: "Gagal" },
] as const;

export default async function KnowledgePage({ params, searchParams }: {
  params: Promise<{ institutionSlug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ institutionSlug }, raw] = await Promise.all([params, searchParams]);
  const { membership } = await requireInstitutionAdmin(institutionSlug);
  const query = parseKnowledgeCollectionQuery(raw);
  const page = await getKnowledgeCollection(membership.institutionId, query);
  const pathname = `/workspace/${institutionSlug}/knowledge`;
  const current = { search: query.search, type: query.type, status: query.status };
  return <div className="flex flex-col gap-6">
    <PageHeader title="Sumber pengetahuan" description="Tambahkan dokumen atau teks untuk pencarian agent. Gunakan Web Scraping untuk sumber dari situs web." action={<AddSourceSurface onSubmit={addSourceAction.bind(null, institutionSlug)} onBatchSubmit={createFileBatchAction.bind(null, institutionSlug)} />} />
    <CollectionToolbar search={query.search} searchLabel="Cari judul sumber" filters={<><div className="flex flex-col gap-1.5 text-sm font-medium"><label htmlFor="knowledge-type">Tipe</label><Select name="type" defaultValue={query.type ?? "all"}><SelectTrigger id="knowledge-type" className="w-44"><SelectValue /></SelectTrigger><SelectContent><SelectGroup>{kindOptions.map((opt) => <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>)}</SelectGroup></SelectContent></Select></div><div className="flex flex-col gap-1.5 text-sm font-medium"><label htmlFor="knowledge-status">Status</label><Select name="status" defaultValue={query.status ?? "all"}><SelectTrigger id="knowledge-status" className="w-44"><SelectValue /></SelectTrigger><SelectContent><SelectGroup>{statusOptions.map((opt) => <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>)}</SelectGroup></SelectContent></Select></div></>} />
    {page.items.length
      ? <KnowledgeCollection institutionSlug={institutionSlug} items={page.items} hasActiveJobs={page.hasActiveJobs} />
      : <PageState kind={page.filtered ? "filtered-empty" : "empty"} title={page.filtered ? "Tidak ada sumber yang cocok" : "Belum ada sumber"} description={page.filtered ? "Ubah pencarian atau filter untuk melihat sumber lain." : "Tambahkan sumber untuk mulai menyiapkan pengetahuan agent."} />}
    <CursorPagination
      previousHref={page.previousCursor ? hrefWithQuery(pathname, current, { cursor: page.previousCursor }) : null}
      nextHref={page.nextCursor ? hrefWithQuery(pathname, current, { cursor: page.nextCursor }) : null}
    />
  </div>;
}
