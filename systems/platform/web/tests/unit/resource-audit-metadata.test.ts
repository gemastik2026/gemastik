import { describe, expect, it } from "vitest";
import { resolveResourceAuditOwner, type AuditEventInput } from "@/lib/audit/service";

const PLATFORM_ACTOR = "20000000-0000-4000-8000-000000000001";
const TARGET_INSTITUTION = "20000000-0000-4000-8000-000000000002";
const OBJECT_ID = "20000000-0000-4000-8000-000000000003";

function ownerEvent(
  overrides: Partial<Extract<AuditEventInput, { ownerScope: string }>> = {},
): Extract<AuditEventInput, { ownerScope: string }> {
  return {
    actorId: PLATFORM_ACTOR,
    actorKind: "platform_admin",
    action: "knowledge.published",
    objectType: "knowledge_source",
    objectId: OBJECT_ID,
    result: "success",
    metadata: {},
    ownerScope: "institution",
    institutionId: TARGET_INSTITUTION,
    ...overrides,
  };
}

describe("resolveResourceAuditOwner", () => {
  it("records a Platform admin operating on an institution resource as cross-owner, scoped to the target", () => {
    expect(resolveResourceAuditOwner(ownerEvent())).toEqual({
      actorKind: "platform_admin",
      ownerScope: "institution",
      institutionId: TARGET_INSTITUTION,
      portal: "platform",
      crossOwner: true,
    });
  });

  it("records a Platform admin operating on a platform resource without cross-owner", () => {
    expect(
      resolveResourceAuditOwner(
        ownerEvent({
          ownerScope: "platform",
          institutionId: null,
        }),
      ),
    ).toEqual({
      actorKind: "platform_admin",
      ownerScope: "platform",
      institutionId: null,
      portal: "platform",
      crossOwner: false,
    });
  });

  it("records an institution admin operating on its own resource as workspace-scoped, never cross-owner", () => {
    expect(
      resolveResourceAuditOwner(
        ownerEvent({
          actorKind: "institution_admin",
          ownerScope: "institution",
          institutionId: TARGET_INSTITUTION,
        }),
      ),
    ).toEqual({
      actorKind: "institution_admin",
      ownerScope: "institution",
      institutionId: TARGET_INSTITUTION,
      portal: "workspace",
      crossOwner: false,
    });
  });

  it("fails closed when owner scope and institution id are inconsistent", () => {
    expect(() =>
      resolveResourceAuditOwner(
        ownerEvent({ ownerScope: "platform", institutionId: TARGET_INSTITUTION }),
      ),
    ).toThrow("RESOURCE_AUDIT_OWNER_INVALID");
    expect(() =>
      resolveResourceAuditOwner(ownerEvent({ ownerScope: "institution", institutionId: null })),
    ).toThrow("RESOURCE_AUDIT_OWNER_INVALID");
  });

  it("derives tenant-shaped events as workspace-scoped institution admin rows", () => {
    expect(
      resolveResourceAuditOwner({
        institutionId: TARGET_INSTITUTION,
        actorId: PLATFORM_ACTOR,
        action: "institution.member_updated",
        objectType: "institution_member",
        objectId: OBJECT_ID,
        result: "success",
        metadata: {},
      }),
    ).toEqual({
      actorKind: "institution_admin",
      ownerScope: "institution",
      institutionId: TARGET_INSTITUTION,
      portal: "workspace",
      crossOwner: false,
    });
  });

  it("derives the unscoped platform institution-creation-failure row as platform-owned", () => {
    expect(
      resolveResourceAuditOwner({
        institutionId: null,
        actorId: PLATFORM_ACTOR,
        action: "institution.created",
        objectType: "institution",
        objectId: OBJECT_ID,
        result: "failure",
        metadata: {},
      }),
    ).toEqual({
      actorKind: "platform_admin",
      ownerScope: "platform",
      institutionId: null,
      portal: "platform",
      crossOwner: false,
    });
  });
});
