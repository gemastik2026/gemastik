import { PageHeader } from "@/components/admin/page-header";
import { NumberedPagination } from "@/components/admin/numbered-pagination";
import { BatchDetail } from "@/components/knowledge/batch-detail";
import { requirePlatformAdmin } from "@/lib/auth/access";
import { createPlatformKnowledgeContext } from "@/lib/knowledge/context";
import { getKnowledgeBatchDetail } from "@/lib/knowledge/batches";
import {
  DEFAULT_PAGE_SIZE,
  paginationHref,
  parsePageParam,
  slicePage,
} from "@/lib/management/pagination";

export default async function PlatformKnowledgeBatchPage({
  params,
  searchParams,
}: {
  params: Promise<{ batchId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ batchId }, raw] = await Promise.all([params, searchParams]);
  const detail = await getKnowledgeBatchDetail({
    context: createPlatformKnowledgeContext(await requirePlatformAdmin()),
    batchId,
  });
  const page = slicePage(detail.files, parsePageParam(raw["page"]), DEFAULT_PAGE_SIZE);
  const pathname = `/platform/knowledge/batches/${batchId}`;
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="Detail unggahan" description="Status pemrosesan batch unggahan." />
      <BatchDetail
        detail={{ ...detail, files: page.items }}
        pagination={
          <NumberedPagination
            page={page.page}
            pageSize={page.pageSize}
            totalItems={page.totalItems}
            hrefForPage={(target) => paginationHref(pathname, {}, "page", target)}
          />
        }
      />
    </div>
  );
}
