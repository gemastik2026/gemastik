import "server-only";

import { appendAuditEvent, type AuditEventInput } from "@/lib/audit/service";
import { apiServerRequest } from "@/lib/api/server-request";
import type { PageMeta } from "@/lib/management/pagination";
import { pageMeta, parsePageParam, DEFAULT_PAGE_SIZE } from "@/lib/management/pagination";
import { invalidateGovAgentRuntimeCache } from "@/lib/gov-agent/runtime-cache";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { institutionLogoUrl } from "./logo";
import { institutionInput, institutionStatusInput, memberStatusInput } from "./schema";

export type InstitutionAdminActor = { id: string; email?: string | null };

export type ManagedInstitution = {
  id: string;
  name: string;
  slug: string;
  status: "active" | "inactive";
  deactivatedAt: string | null;
  createdBy: string;
};

export type InstitutionAdminPort = {
  insertInstitution: (input: {
    name: string;
    slug: string;
    createdBy: string;
  }) => Promise<ManagedInstitution>;
  updateInstitutionStatus: (
    institutionId: string,
    status: "active" | "inactive",
  ) => Promise<ManagedInstitution>;
  updateMemberStatus: (
    memberId: string,
    status: "active" | "inactive",
    institutionId: string,
  ) => Promise<void>;
  appendAudit: (event: AuditEventInput) => Promise<void>;
};

type AuditFailureReport = Pick<
  AuditEventInput,
  "institutionId" | "action" | "objectType" | "objectId" | "result"
>;

type ServiceOptions = {
  reportAuditFailure?: (event: AuditFailureReport) => void;
};

function audit(port: InstitutionAdminPort, event: AuditEventInput) {
  return port.appendAudit(event);
}

function failureMessage(error: unknown) {
  return error instanceof Error ? error.message : "Operasi tidak dapat diproses.";
}

function defaultAuditFailureReporter({ action, objectType, result }: AuditFailureReport) {
  console.error("Audit event could not be appended after an operation completed.", {
    action,
    objectType,
    result,
  });
}

async function appendAuditWithoutChangingOutcome(
  port: InstitutionAdminPort,
  event: AuditEventInput,
  reportAuditFailure: (event: AuditFailureReport) => void,
) {
  try {
    await audit(port, event);
  } catch {
    reportAuditFailure({
      institutionId: event.institutionId,
      action: event.action,
      objectType: event.objectType,
      objectId: event.objectId,
      result: event.result,
    });
  }
}

export function createInstitutionService(port: InstitutionAdminPort, options: ServiceOptions = {}) {
  const reportAuditFailure = options.reportAuditFailure ?? defaultAuditFailureReporter;

  return {
    async create(input: unknown, actor: InstitutionAdminActor) {
      const parsed = institutionInput.parse(input);
      let institution: ManagedInstitution;
      try {
        institution = await port.insertInstitution({ ...parsed, createdBy: actor.id });
      } catch (error) {
        await appendAuditWithoutChangingOutcome(
          port,
          {
            institutionId: null,
            actorId: actor.id,
            action: "institution.created",
            objectType: "institution",
            objectId: parsed.slug,
            result: "failure",
            metadata: { slug: parsed.slug },
          },
          reportAuditFailure,
        );
        throw new Error(failureMessage(error));
      }
      await appendAuditWithoutChangingOutcome(
        port,
        {
          institutionId: institution.id,
          actorId: actor.id,
          action: "institution.created",
          objectType: "institution",
          objectId: institution.id,
          result: "success",
          metadata: { slug: institution.slug, status: institution.status },
        },
        reportAuditFailure,
      );
      return institution;
    },

    async setStatus(institutionId: string, input: unknown, actor: InstitutionAdminActor) {
      const status = institutionStatusInput.parse(input);
      try {
        const institution = await port.updateInstitutionStatus(institutionId, status);
        await appendAuditWithoutChangingOutcome(
          port,
          {
            institutionId,
            actorId: actor.id,
            action: "institution.status_changed",
            objectType: "institution",
            objectId: institutionId,
            result: "success",
            metadata: { status: institution.status },
          },
          reportAuditFailure,
        );
        return institution;
      } catch (error) {
        await appendAuditWithoutChangingOutcome(
          port,
          {
            institutionId,
            actorId: actor.id,
            action: "institution.status_changed",
            objectType: "institution",
            objectId: institutionId,
            result: "failure",
            metadata: { status },
          },
          reportAuditFailure,
        );
        throw new Error(failureMessage(error));
      }
    },

    async setMemberStatus(
      institutionId: string,
      memberId: string,
      input: unknown,
      actor: InstitutionAdminActor,
    ) {
      const status = memberStatusInput.parse(input);
      try {
        await port.updateMemberStatus(memberId, status, institutionId);
        await appendAuditWithoutChangingOutcome(
          port,
          {
            institutionId,
            actorId: actor.id,
            action: "institution_member.status_changed",
            objectType: "institution_member",
            objectId: memberId,
            result: "success",
            metadata: { status },
          },
          reportAuditFailure,
        );
      } catch (error) {
        await appendAuditWithoutChangingOutcome(
          port,
          {
            institutionId,
            actorId: actor.id,
            action: "institution_member.status_changed",
            objectType: "institution_member",
            objectId: memberId,
            result: "failure",
            metadata: { status },
          },
          reportAuditFailure,
        );
        throw new Error(failureMessage(error));
      }
    },
  };
}

function databaseError(error: unknown, message: string): never {
  if (error) throw new Error(message);
  throw new Error(message);
}

export function createProductionInstitutionAdminPort(): InstitutionAdminPort {
  const supabase = createAdminSupabase();

  return {
    async insertInstitution(input) {
      const { data, error } = await supabase
        .from("institutions")
        .insert({ name: input.name, slug: input.slug, created_by: input.createdBy })
        .select("id,name,slug,status,deactivated_at,created_by")
        .single();
      if (error) databaseError(error, "Instansi tidak dapat dibuat.");
      return {
        id: data.id,
        name: data.name,
        slug: data.slug,
        status: data.status,
        deactivatedAt: data.deactivated_at,
        createdBy: data.created_by,
      };
    },

    async updateInstitutionStatus(institutionId, status) {
      const { data, error } = await supabase
        .from("institutions")
        .update({ status, deactivated_at: status === "inactive" ? new Date().toISOString() : null })
        .eq("id", institutionId)
        .select("id,name,slug,status,deactivated_at,created_by")
        .single();
      if (error) databaseError(error, "Status instansi tidak dapat diperbarui.");
      invalidateGovAgentRuntimeCache();
      return {
        id: data.id,
        name: data.name,
        slug: data.slug,
        status: data.status,
        deactivatedAt: data.deactivated_at,
        createdBy: data.created_by,
      };
    },

    async updateMemberStatus(memberId, status, institutionId) {
      const { data, error } = await supabase
        .from("institution_members")
        .update({ status })
        .eq("id", memberId)
        .eq("institution_id", institutionId)
        .select("id")
        .maybeSingle();
      if (error || !data) throw new Error("Status anggota tidak dapat diperbarui.");
    },

    appendAudit: appendAuditEvent,
  };
}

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
  options: { membersPage?: number; pageSize?: number } = {},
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
    membersPage?: { page: number; pageSize: number; totalItems: number; totalPages: number };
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
