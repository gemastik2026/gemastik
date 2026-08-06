import "server-only";

import { appendAuditEvent, type AuditEventInput } from "@/lib/audit/service";
import { serverEnv } from "@/lib/env";
import { invalidateGovAgentRuntimeCache } from "@/lib/gov-agent/runtime-cache";
import { createAdminSupabase } from "@/lib/supabase/admin";
import { institutionLogoUrl } from "./logo";
import {
  institutionInput,
  institutionStatusInput,
  invitationInput,
  memberStatusInput,
} from "./schema";

export type InstitutionAdminActor = { id: string; email?: string | null };

export type ManagedInstitution = {
  id: string;
  name: string;
  slug: string;
  status: "active" | "inactive";
  deactivatedAt: string | null;
  createdBy: string;
};

export type ManagedInvitation = {
  id: string;
  institutionId: string;
  email: string;
  status: "pending" | "accepted" | "expired" | "revoked";
  expiresAt: string;
  invitedBy: string;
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
  insertInvitation: (input: {
    institutionId: string;
    email: string;
    invitedBy: string;
    expiresAt: string;
  }) => Promise<ManagedInvitation>;
  updateInvitationStatus: (
    invitationId: string,
    status: "revoked",
  ) => Promise<void>;
  markInvitationEmailSent: (invitationId: string) => Promise<void>;
  sendAuthInvitation: (input: { email: string; redirectTo: string }) => Promise<void>;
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
  appUrl?: string;
  now?: () => Date;
  reportAuditFailure?: (event: AuditFailureReport) => void;
};

function audit(
  port: InstitutionAdminPort,
  event: AuditEventInput,
) {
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
  const now = options.now ?? (() => new Date());
  const reportAuditFailure = options.reportAuditFailure ?? defaultAuditFailureReporter;

  return {
    async create(input: unknown, actor: InstitutionAdminActor) {
      const parsed = institutionInput.parse(input);
      let institution: ManagedInstitution;
      try {
        institution = await port.insertInstitution({ ...parsed, createdBy: actor.id });
      } catch (error) {
        await appendAuditWithoutChangingOutcome(port, {
          institutionId: null,
          actorId: actor.id,
          action: "institution.created",
          objectType: "institution",
          objectId: parsed.slug,
          result: "failure",
          metadata: { slug: parsed.slug },
        }, reportAuditFailure);
        throw new Error(failureMessage(error));
      }
      await appendAuditWithoutChangingOutcome(port, {
        institutionId: institution.id,
        actorId: actor.id,
        action: "institution.created",
        objectType: "institution",
        objectId: institution.id,
        result: "success",
        metadata: { slug: institution.slug, status: institution.status },
      }, reportAuditFailure);
      return institution;
    },

    async setStatus(institutionId: string, input: unknown, actor: InstitutionAdminActor) {
      const status = institutionStatusInput.parse(input);
      try {
        const institution = await port.updateInstitutionStatus(institutionId, status);
        await appendAuditWithoutChangingOutcome(port, {
          institutionId,
          actorId: actor.id,
          action: "institution.status_changed",
          objectType: "institution",
          objectId: institutionId,
          result: "success",
          metadata: { status: institution.status },
        }, reportAuditFailure);
        return institution;
      } catch (error) {
        await appendAuditWithoutChangingOutcome(port, {
          institutionId,
          actorId: actor.id,
          action: "institution.status_changed",
          objectType: "institution",
          objectId: institutionId,
          result: "failure",
          metadata: { status },
        }, reportAuditFailure);
        throw new Error(failureMessage(error));
      }
    },

    async invite(institutionId: string, input: unknown, actor: InstitutionAdminActor) {
      const { email } = invitationInput.parse(
        typeof input === "string" ? { email: input } : input,
      );
      const expiresAt = new Date(now().getTime() + 7 * 24 * 60 * 60 * 1000).toISOString();
      let invitation: ManagedInvitation;
      try {
        invitation = await port.insertInvitation({
          institutionId,
          email,
          invitedBy: actor.id,
          expiresAt,
        });
      } catch (error) {
        await appendAuditWithoutChangingOutcome(port, {
          institutionId,
          actorId: actor.id,
          action: "institution_admin.invited",
          objectType: "invitation",
          objectId: email,
          result: "failure",
          metadata: { email },
        }, reportAuditFailure);
        throw new Error(failureMessage(error));
      }
      const appUrl = options.appUrl ?? serverEnv().APP_URL;
      const redirectTo = `${appUrl}/auth/confirm?next=/update-password&invitation=${invitation.id}`;

      try {
        await port.sendAuthInvitation({ email, redirectTo });
      } catch (error) {
        let cancellationError: unknown;
        try {
          await port.updateInvitationStatus(invitation.id, "revoked");
        } catch (revokeError) {
          cancellationError = revokeError;
        }
        await appendAuditWithoutChangingOutcome(port, {
          institutionId,
          actorId: actor.id,
          action: "institution_admin.invited",
          objectType: "invitation",
          objectId: invitation.id,
          result: "failure",
          metadata: { invitationId: invitation.id, email },
        }, reportAuditFailure);
        if (cancellationError) {
          throw new Error(
            "Email invitation failed. Automatic cancellation failed; please reissue the invitation.",
          );
        }
        throw new Error(failureMessage(error));
      }

      try {
        await port.markInvitationEmailSent(invitation.id);
      } catch {
        await appendAuditWithoutChangingOutcome(port, {
          institutionId,
          actorId: actor.id,
          action: "institution_admin.invited",
          objectType: "invitation",
          objectId: invitation.id,
          result: "failure",
          metadata: { invitationId: invitation.id, email },
        }, reportAuditFailure);
        throw new Error(
          "Email invitation may have been sent but could not be activated; please reissue the invitation.",
        );
      }

      await appendAuditWithoutChangingOutcome(port, {
        institutionId,
        actorId: actor.id,
        action: "institution_admin.invited",
        objectType: "invitation",
        objectId: invitation.id,
        result: "success",
        metadata: { invitationId: invitation.id, email, expiresAt },
      }, reportAuditFailure);
      return invitation;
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
        await appendAuditWithoutChangingOutcome(port, {
          institutionId,
          actorId: actor.id,
          action: "institution_member.status_changed",
          objectType: "institution_member",
          objectId: memberId,
          result: "success",
          metadata: { status },
        }, reportAuditFailure);
      } catch (error) {
        await appendAuditWithoutChangingOutcome(port, {
          institutionId,
          actorId: actor.id,
          action: "institution_member.status_changed",
          objectType: "institution_member",
          objectId: memberId,
          result: "failure",
          metadata: { status },
        }, reportAuditFailure);
        throw new Error(failureMessage(error));
      }
    },
  };
}

function databaseError(error: unknown, message: string): never {
  if (error) throw new Error(message);
  throw new Error(message);
}

function shouldUseNoEmailInvitationBridge() {
  return process.env.NODE_ENV !== "production"
    && process.env.RUN_PLATFORM_E2E === "true"
    && process.env.SUPABASE_TEST_TARGET_CONFIRMED === "true"
    && process.env.SUPABASE_AUTH_TEST_NO_EMAIL === "true";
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
      if (error || !data) databaseError(error, "Instansi tidak dapat dibuat.");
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
      if (error || !data) databaseError(error, "Status instansi tidak dapat diperbarui.");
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

    async insertInvitation(input) {
      const { data: invitationId, error: creationError } = await supabase.rpc(
        "create_pending_invitation",
        {
          p_institution_id: input.institutionId,
          p_email: input.email,
          p_invited_by: input.invitedBy,
          p_expires_at: input.expiresAt,
        },
      );
      if (creationError || !invitationId) databaseError(creationError, "Undangan tidak dapat disimpan.");
      return {
        id: invitationId,
        institutionId: input.institutionId,
        email: input.email,
        status: "pending",
        expiresAt: input.expiresAt,
        invitedBy: input.invitedBy,
      };
    },

    async updateInvitationStatus(invitationId, status) {
      if (status !== "revoked") throw new Error("Status undangan tidak dapat diperbarui.");
      const { error } = await supabase.rpc("revoke_undelivered_invitation", {
        p_invitation_id: invitationId,
      });
      if (error) throw new Error("Status undangan tidak dapat diperbarui.");
    },

    async markInvitationEmailSent(invitationId) {
      const { error } = await supabase.rpc("mark_invitation_email_sent", {
        p_invitation_id: invitationId,
      });
      if (error) throw new Error("Status undangan tidak dapat diperbarui.");
    },

    async sendAuthInvitation({ email, redirectTo }) {
      if (shouldUseNoEmailInvitationBridge()) {
        const { error } = await supabase.auth.admin.generateLink({
          type: "invite",
          email,
          options: { redirectTo },
        });
        if (error) throw new Error("Undangan Auth pengujian tidak dapat dibuat.");
        return;
      }
      const { error } = await supabase.auth.admin.inviteUserByEmail(email, { redirectTo });
      if (error) throw new Error("Undangan email tidak dapat dikirim.");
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

export type PlatformInstitutionListItem = Pick<ManagedInstitution, "id" | "name" | "slug" | "status" | "createdBy" | "deactivatedAt">;

export async function listPlatformInstitutions(): Promise<PlatformInstitutionListItem[]> {
  const { data, error } = await createAdminSupabase()
    .from("institutions")
    .select("id,name,slug,status,created_by,deactivated_at")
    .order("created_at", { ascending: false });
  if (error) throw new Error("Daftar instansi tidak dapat dimuat.");
  return data.map((item) => ({
    id: item.id,
    name: item.name,
    slug: item.slug,
    status: item.status,
    createdBy: item.created_by,
    deactivatedAt: item.deactivated_at,
  }));
}

export type PlatformInstitutionDetail = {
  institution: PlatformInstitutionListItem & { logoUrl: string };
  invitations: Array<Pick<ManagedInvitation, "id" | "email" | "status" | "expiresAt">>;
  members: Array<{ id: string; email: string; displayName: string | null; status: "active" | "inactive" }>;
};

export async function getPlatformInstitutionDetail(
  institutionId: string,
): Promise<PlatformInstitutionDetail | null> {
  const supabase = createAdminSupabase();
  const institutionPromise = supabase
    .from("institutions")
    .select("id,name,slug,status,created_by,deactivated_at,logo_path")
    .eq("id", institutionId)
    .maybeSingle();
  const invitationsPromise = supabase
    .from("invitations")
    .select("id,email,status,expires_at")
    .eq("institution_id", institutionId)
    .eq("status", "pending")
    .order("created_at", { ascending: false });
  const membersPromise = supabase
    .from("institution_members")
    .select("id,status,profiles!inner(email,display_name)")
    .eq("institution_id", institutionId)
    .order("created_at", { ascending: false });
  const [institutionResult, invitationsResult, membersResult] = await Promise.all([
    institutionPromise,
    invitationsPromise,
    membersPromise,
  ]);
  if (institutionResult.error || invitationsResult.error || membersResult.error) {
    throw new Error("Detail instansi tidak dapat dimuat.");
  }
  if (!institutionResult.data) return null;
  return {
    institution: {
      id: institutionResult.data.id,
      name: institutionResult.data.name,
      slug: institutionResult.data.slug,
      logoUrl: institutionLogoUrl(institutionResult.data.logo_path),
      status: institutionResult.data.status,
      createdBy: institutionResult.data.created_by,
      deactivatedAt: institutionResult.data.deactivated_at,
    },
    invitations: invitationsResult.data.map((item) => ({
      id: item.id,
      email: item.email,
      status: item.status,
      expiresAt: item.expires_at,
    })),
    members: membersResult.data.map((item) => ({
      id: item.id,
      email: item.profiles.email,
      displayName: item.profiles.display_name,
      status: item.status,
    })),
  };
}
