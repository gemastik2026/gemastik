import "server-only";

import sanitizeHtml from "sanitize-html";
import { apiServerRequest } from "@/lib/api/server-request";
import {
  DEFAULT_PAGE_SIZE,
  pageMeta,
  parsePageParam,
  type PageMeta,
} from "@/lib/management/pagination";
import { sourceIdSchema } from "./schema";
import type {
  KnowledgeIntakeListItem,
  KnowledgeItemDetailView,
  KnowledgeProcessingStatus,
  KnowledgePublicationAction,
  KnowledgeReviewStatus,
} from "./types";
import type { KnowledgeAuthorizationContext } from "./context";

const reviewableStatuses = new Set([
  "parsing",
  "awaiting_review",
  "rejected",
  "approved",
  "parse_failed",
]);

const processingStateLabels: Record<string, string> = {
  uploaded: "Terunggah",
  parsing: "Memparsing",
  awaiting_review: "Menunggu review",
  rejected: "Ditolak",
  approved: "Disetujui",
  indexing: "Mengindeks",
  ready: "Siap",
  parse_failed: "Gagal parsing",
  index_failed: "Gagal mengindeks",
  pending: "Menunggu",
  processing: "Diproses",
  failed: "Gagal",
};

export class KnowledgeSourceNotFoundError extends Error {
  constructor() {
    super("Sumber pengetahuan tidak ditemukan.");
    this.name = "KnowledgeSourceNotFoundError";
  }
}

type KnowledgeDetailApiResponse = {
  id: string;
  title: string;
  kind: KnowledgeItemDetailView["kind"];
  status: KnowledgeProcessingStatus;
  updatedAt: string;
  mimeType: string | null;
  byteSize: number | null;
  sourceUrl: string | null;
  isActive: boolean;
  errorCode: string | null;
  errorMessage: string | null;
  editVersion: number;
  latestRevisionId: string | null;
  indexedRevisionId: string | null;
  activeRevisionId: string | null;
  publicationState: KnowledgeItemDetailView["publicationState"];
  pendingAction: KnowledgePublicationAction | null;
  indexedAt: string | null;
  checksum: string | null;
  indexedDocumentAvailable: boolean;
  sourceJobId: string | null;
  sourceResultId: string | null;
  canonicalUrl: string | null;
  finalUrl: string | null;
  preview: { mediaType: "text/markdown" | "text/plain"; text: string };
  availableAction: KnowledgePublicationAction | null;
  publicationFailure: { code: string; summary: string } | null;
  reviewAvailable: boolean;
  reviewStatus: KnowledgeReviewStatus | null;
  reviewError: { code: string; message: string } | null;
};

function knowledgeApiBasePath(context: KnowledgeAuthorizationContext): string {
  if (context.portal === "platform") return "/api/platform/knowledge";
  if (!context.contextInstitutionSlug) throw new KnowledgeSourceNotFoundError();
  return `/api/workspaces/${encodeURIComponent(context.contextInstitutionSlug)}/knowledge`;
}

export async function getKnowledgeItemDetail(
  context: KnowledgeAuthorizationContext,
  sourceId: string,
): Promise<KnowledgeItemDetailView> {
  if (!sourceIdSchema.safeParse(sourceId).success) throw new KnowledgeSourceNotFoundError();
  const response = await apiServerRequest<KnowledgeDetailApiResponse>(
    `${knowledgeApiBasePath(context)}/${encodeURIComponent(sourceId)}`,
  );
  if (response.status === 404) throw new KnowledgeSourceNotFoundError();
  if (!response.ok || !response.data) {
    throw new Error("Detail sumber pengetahuan tidak dapat dimuat.");
  }
  const detail = response.data;
  const basePath =
    context.portal === "platform"
      ? "/platform/knowledge"
      : `/workspace/${String(context.contextInstitutionSlug)}/knowledge`;
  return {
    id: detail.id,
    title: detail.title,
    kind: detail.kind,
    status: detail.status,
    publicationState: detail.activeRevisionId ? "published" : "unpublished",
    pendingAction: detail.pendingAction,
    indexedRevisionId: detail.indexedRevisionId,
    activeRevisionId: detail.activeRevisionId,
    updatedAt: detail.updatedAt,
    mimeType: detail.mimeType,
    byteSize: detail.byteSize,
    sourceUrl: detail.sourceUrl,
    isActive: detail.isActive,
    errorCode: detail.errorCode,
    errorMessage: detail.errorMessage,
    editVersion: detail.editVersion,
    latestRevisionId: detail.latestRevisionId,
    checksum: detail.checksum,
    indexedAt: detail.indexedAt,
    sourceJob:
      detail.sourceJobId === null
        ? null
        : {
            id: detail.sourceJobId,
            href: `${basePath}/web-scraping/jobs/${detail.sourceJobId}`,
          },
    sourceResultId: detail.sourceResultId,
    canonicalUrl: detail.canonicalUrl,
    finalUrl: detail.finalUrl,
    preview: detail.preview,
    availableAction: detail.availableAction,
    publicationFailure: detail.publicationFailure,
    reviewAvailable: detail.reviewAvailable,
    reviewStatus: detail.reviewStatus,
    reviewError: detail.reviewError,
  };
}

export function sanitizeKnowledgeHtml(html: string): string {
  return sanitizeHtml(html, {
    allowedTags: [
      "article",
      "section",
      "header",
      "footer",
      "h1",
      "h2",
      "h3",
      "h4",
      "h5",
      "h6",
      "p",
      "ul",
      "ol",
      "li",
      "blockquote",
      "pre",
      "code",
      "table",
      "thead",
      "tbody",
      "tr",
      "th",
      "td",
      "strong",
      "em",
      "br",
      "a",
    ],
    allowedAttributes: {
      a: ["href", "target", "rel"],
    },
    transformTags: {
      a: (_tagName, attribs): { tagName: "a"; attribs: Record<string, string> } => {
        const href = typeof attribs["href"] === "string" ? attribs["href"].trim() : "";
        if (!/^https?:\/\//i.test(href)) return { tagName: "a", attribs: {} };
        return { tagName: "a", attribs: { href, target: "_blank", rel: "noopener noreferrer" } };
      },
    },
    disallowedTagsMode: "discard",
  });
}

export function getKnowledgeIntakeQueue(
  context: KnowledgeAuthorizationContext,
): Promise<KnowledgeIntakeListItem[]>;
export function getKnowledgeIntakeQueue(
  context: KnowledgeAuthorizationContext,
  options: { page?: number | undefined; pageSize?: number | undefined },
): Promise<{ items: KnowledgeIntakeListItem[] } & PageMeta>;
export async function getKnowledgeIntakeQueue(
  context: KnowledgeAuthorizationContext,
  options?: { page?: number | undefined; pageSize?: number | undefined },
): Promise<KnowledgeIntakeListItem[] | ({ items: KnowledgeIntakeListItem[] } & PageMeta)> {
  const numbered = options !== undefined;
  const params = new URLSearchParams();
  const page = parsePageParam(options?.page ?? 1);
  const pageSize = options?.pageSize ?? DEFAULT_PAGE_SIZE;
  if (numbered) {
    params.set("mode", "numbered");
    params.set("page", String(page));
    params.set("pageSize", String(pageSize));
  }
  let apiBasePath: string;
  if (context.portal === "platform") {
    apiBasePath = "/api/platform/knowledge";
    params.set("owner", context.contextInstitutionId ?? "platform");
  } else {
    if (!context.contextInstitutionSlug) {
      throw new Error("Antrean intake tidak dapat dimuat.");
    }
    apiBasePath = `/api/workspaces/${encodeURIComponent(context.contextInstitutionSlug)}/knowledge`;
  }

  const result = await apiServerRequest<{
    items: Array<{
      id: string;
      title: string;
      kind: KnowledgeIntakeListItem["kind"];
      status: string;
      updated_at: string;
    }>;
    page?: number | undefined;
    pageSize?: number | undefined;
    totalItems?: number | undefined;
    totalPages?: number | undefined;
  }>(`${apiBasePath}/intake?${params.toString()}`);
  if (!result.ok || !result.data) {
    throw new Error("Antrean intake tidak dapat dimuat.");
  }

  const basePath =
    context.portal === "platform"
      ? "/platform/knowledge"
      : `/workspace/${String(context.contextInstitutionSlug)}/knowledge`;
  const items = result.data.items.map((row) => {
    const status = row.status;
    const reviewHref = reviewableStatuses.has(status) ? `${basePath}/${row.id}/review` : null;
    return {
      id: row.id,
      title: row.title,
      kind: row.kind,
      processingState: processingStateLabels[status] ?? status,
      detailHref: `${basePath}/${row.id}`,
      reviewHref,
      updatedAt: row.updated_at,
    };
  });
  if (!numbered) return items;
  return {
    items,
    ...pageMeta(
      result.data.page ?? page,
      result.data.pageSize ?? pageSize,
      result.data.totalItems ?? items.length,
    ),
  };
}
