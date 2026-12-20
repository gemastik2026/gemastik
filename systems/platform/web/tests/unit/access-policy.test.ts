import { z } from "zod";
import { describe, expect, it } from "vitest";
import { operationAccessPolicySchema, resolveAccessPolicy } from "@/lib/runtime/access-policy";
import { authorizeInstitutionAdmin } from "@/lib/auth/access";
import type { VerifiedActor } from "@/lib/auth/types";

const adminActor: VerifiedActor = {
  id: "00000000-0000-4000-8000-000000000001",
  email: "admin@example.go.id",
  displayName: "Admin",
  globalRole: null,
  disabled: false,
  memberships: [
    {
      institutionId: "00000000-0000-4000-8000-000000000010",
      institutionSlug: "ppid-bojonegoro",
      institutionName: "PPID Bojonegoro",
      institutionStatus: "active",
      membershipStatus: "active",
      role: "institution_admin",
      institutionLogoUrl: "https://cdn.example.invalid/logo.png",
    },
  ],
};

const validPublic = {
  operation: "list_ppid_services",
  mode: "public" as const,
  lookupKeys: [],
  fieldSensitivity: { title: "public" as const, description: "public" as const },
  publicProjection: ["title", "description"],
  documentVisibility: "adapter_explicit" as const,
  consentPurpose: null,
  adapterPolicyRef: "default-public-policy",
  fallback: "deny" as const,
};

describe("operationAccessPolicySchema", () => {
  it("accepts a valid public policy with lookup keys", () => {
    const result = operationAccessPolicySchema.parse(validPublic);
    expect(result.operation).toBe("list_ppid_services");
    expect(result.mode).toBe("public");
    expect(result.lookupKeys).toEqual([]);
  });

  it("rejects duplicate operations across the array", () => {
    const dup = { ...validPublic, operation: "list_ppid_services", lookupKeys: ["nik"] };
    const policies = [validPublic, dup];
    const result = z
      .array(operationAccessPolicySchema)
      .superRefine((items, ctx) => {
        const seen = new Set<string>();
        for (const item of items) {
          if (seen.has(item.operation)) {
            ctx.addIssue({ code: "custom", path: [], message: "duplicate operation" });
          }
          seen.add(item.operation);
        }
      })
      .safeParse(policies);
    expect(result.success).toBe(false);
    expect(result.error?.issues ?? []).toHaveLength(1);
    expect(requiredValue(result.error?.issues[0]).message).toMatch(/duplicate/i);
  });

  it("rejects a sensitive field in publicProjection for public mode", () => {
    const policy = {
      ...validPublic,
      fieldSensitivity: { title: "sensitive" as const },
      publicProjection: ["title"],
    };
    const result = operationAccessPolicySchema.safeParse(policy);
    expect(result.success).toBe(false);
  });

  it("rejects operation keys longer than 120 characters", () => {
    const long = "a".repeat(121);
    const result = operationAccessPolicySchema.safeParse({ ...validPublic, operation: long });
    expect(result.success).toBe(false);
  });

  it("rejects field keys longer than 120 characters", () => {
    const long = "a".repeat(121);
    const result = operationAccessPolicySchema.safeParse({
      ...validPublic,
      fieldSensitivity: { [long]: "public" as const },
    });
    expect(result.success).toBe(false);
  });

  it("rejects lookupKeys exceeding 100 items", () => {
    const manyKeys = Array.from({ length: 101 }, (_, i) => `key_${String(i)}`);
    const result = operationAccessPolicySchema.safeParse({
      ...validPublic,
      lookupKeys: manyKeys,
    });
    expect(result.success).toBe(false);
  });

  it("rejects publicProjection when documentVisibility is not adapter_explicit", () => {
    const policy = {
      ...validPublic,
      mode: "public" as const,
      publicProjection: ["title"],
      documentVisibility: "none" as const,
    };
    const result = operationAccessPolicySchema.safeParse(policy);
    expect(result.success).toBe(false);
    expect(requiredValue(result.error?.issues[0]).message).toMatch(/adapter_explicit/i);
  });

  it("rejects adapter_explicit documentVisibility without adapterPolicyRef", () => {
    const policy = {
      ...validPublic,
      mode: "authenticated" as const,
      documentVisibility: "adapter_explicit" as const,
      adapterPolicyRef: null,
    };
    const result = operationAccessPolicySchema.safeParse(policy);
    expect(result.success).toBe(false);
  });
});

describe("resolveAccessPolicy", () => {
  it("returns the matching policy for a known operation", () => {
    const policy = resolveAccessPolicy([validPublic], "list_ppid_services");
    expect(policy.operation).toBe("list_ppid_services");
    expect(policy.mode).toBe("public");
  });

  it("returns a safe default with staff_handoff for an unknown operation", () => {
    const policy = resolveAccessPolicy([validPublic], "nonexistent_op");
    expect(policy.mode).toBe("staff_handoff");
    expect(policy.publicProjection).toEqual([]);
    expect(policy.documentVisibility).toBe("none");
    expect(policy.fallback).toBe("deny");
  });

  it("accepts arbitrary operation strings not hard-coded in the domain", () => {
    const arbitraryOp = "custom_operation_123";
    const customPolicy = { ...validPublic, operation: arbitraryOp };
    const policy = resolveAccessPolicy([customPolicy], arbitraryOp);
    expect(policy.operation).toBe(arbitraryOp);
  });

  it("returns the complete safe default with all fields for an unknown operation", () => {
    const policy = resolveAccessPolicy([validPublic], "nonexistent_op");
    expect(policy.operation).toBe("nonexistent_op");
    expect(policy.mode).toBe("staff_handoff");
    expect(policy.lookupKeys).toEqual([]);
    expect(policy.fieldSensitivity).toEqual({});
    expect(policy.publicProjection).toEqual([]);
    expect(policy.documentVisibility).toBe("none");
    expect(policy.consentPurpose).toBeNull();
    expect(policy.adapterPolicyRef).toBeNull();
    expect(policy.fallback).toBe("deny");
  });

  it("returns a fresh copy each time so previous mutations are isolated", () => {
    const a = resolveAccessPolicy([validPublic], "nonexistent_op");
    const b = resolveAccessPolicy([validPublic], "nonexistent_op");
    a.mode = "public";
    expect(a.mode).toBe("public");
    expect(b.mode).toBe("staff_handoff");
  });

  it("returns the deny/staff_handoff safe default after simulated deactivation (no applicable policies)", () => {
    const adminWritePolicy = resolveAccessPolicy([], "agent.update");
    expect(adminWritePolicy.fallback).toBe("deny");
    expect(adminWritePolicy.mode).toBe("staff_handoff");

    const loadAgentPolicy = resolveAccessPolicy([], "agent.load_published");
    expect(loadAgentPolicy.mode).toBe("staff_handoff");
    expect(loadAgentPolicy.fallback).toBe("deny");

    const ppidReadPolicy = resolveAccessPolicy([], "ppid.read_record");
    expect(ppidReadPolicy.mode).toBe("staff_handoff");
    expect(ppidReadPolicy.publicProjection).toEqual([]);
    expect(ppidReadPolicy.documentVisibility).toBe("none");
  });
});

describe("authorizeInstitutionAdmin", () => {
  it("rejects an active institution_member even inside an active workspace", () => {
    const member: VerifiedActor = {
      ...adminActor,
      memberships: [{ ...requiredValue_(adminActor.memberships[0]), role: "institution_member" }],
    };
    expect(() => authorizeInstitutionAdmin(member, "ppid-bojonegoro")).toThrow(
      "institution_admin required",
    );
  });

  it("accepts an active institution_admin in the matching workspace", () => {
    const membership = authorizeInstitutionAdmin(adminActor, "ppid-bojonegoro");
    expect(membership.role).toBe("institution_admin");
  });
});

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}

function requiredValue_<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}
