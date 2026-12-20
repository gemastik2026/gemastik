import "server-only";

import { apiServerRequest } from "@/lib/api/server-request";
import type { PageMeta } from "@/lib/management/pagination";
import { pageMeta, parsePageParam, DEFAULT_PAGE_SIZE } from "@/lib/management/pagination";
import { institutionLogoUrl } from "./logo";

export type ManagedInstitution = {
  id: string;
  name: string;
  slug: string;
  status: "active" | "inactive";
  deactivatedAt: string | null;
  createdBy: string;
};

export type PlatformInstitutionListItem = Pick<
  ManagedInstitution,
  "id" | "name" | "slug" | "status" | "createdBy" | "deactivatedAt"
>;

type PlatformInstitutionApiRow = {
  id: string;
  name: string;
  slug: string;
  status: "active" | "inactive";
  created_by: string | null;
  deactivated_at: string | null;
  logo_path: string | null;
};

export async function listPlatformInstitutions(): Promise<PlatformInstitutionListItem[]> {
  const result = await apiServerRequest<{ institutions: PlatformInstitutionApiRow[] }>(
    "/api/platform/institutions",
  );
  if (!result.ok || !result.data) throw new Error("Daftar instansi tidak dapat dimuat.");
  return result.data.institutions.map((item) => ({
    id: item.id,
    name: item.name,
    slug: item.slug,
    status: item.status,
    createdBy: item.created_by ?? "",
    deactivatedAt: item.deactivated_at,
  }));
}

export type PlatformInstitutionDetail = {
  institution: PlatformInstitutionListItem & { logoUrl: string };
  members: Array<{
    id: string;
    email: string;
    displayName: string | null;
    status: "active" | "inactive";
  }>;
  membersPage: PageMeta;
};

export async function getPlatformInstitutionDetail(
  institutionId: string,
  options: { membersPage?: number | undefined; pageSize?: number | undefined } = {},
): Promise<PlatformInstitutionDetail | null> {
  const pageSize = options.pageSize ?? DEFAULT_PAGE_SIZE;
  const membersPage = parsePageParam(options.membersPage ?? 1);
  const result = await apiServerRequest<{
    institution: PlatformInstitutionApiRow;
    members: Array<{
      id: string;
      email: string;
      display_name: string | null;
      status: "active" | "inactive";
    }>;
    membersPage?:
      { page: number; pageSize: number; totalItems: number; totalPages: number } | undefined;
  }>(
    `/api/platform/institutions/${institutionId}?membersPage=${String(membersPage)}&membersPageSize=${String(pageSize)}`,
  );
  if (result.status === 404) return null;
  if (!result.ok || !result.data) throw new Error("Detail instansi tidak dapat dimuat.");
  const { institution, members } = result.data;
  const meta = result.data.membersPage
    ? pageMeta(
        result.data.membersPage.page,
        result.data.membersPage.pageSize,
        result.data.membersPage.totalItems,
      )
    : pageMeta(membersPage, pageSize, members.length);
  return {
    institution: {
      id: institution.id,
      name: institution.name,
      slug: institution.slug,
      logoUrl: institutionLogoUrl(institution.logo_path),
      status: institution.status,
      createdBy: institution.created_by ?? "",
      deactivatedAt: institution.deactivated_at,
    },
    members: members.map((item) => ({
      id: item.id,
      email: item.email,
      displayName: item.display_name,
      status: item.status,
    })),
    membersPage: meta,
  };
}
