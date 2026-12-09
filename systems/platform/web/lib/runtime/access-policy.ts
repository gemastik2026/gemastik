import { z } from "zod";

export type AccessMode =
  "public" | "case_token" | "identity_verification" | "authenticated" | "staff_handoff";

export type DataClassification = "public" | "personal" | "sensitive";

export type OperationAccessPolicy = {
  operation: string;
  mode: AccessMode;
  lookupKeys: string[];
  fieldSensitivity: Record<string, DataClassification>;
  publicProjection: string[];
  documentVisibility: "none" | "adapter_explicit";
  consentPurpose: string | null;
  adapterPolicyRef: string | null;
  fallback: "deny" | "staff_handoff";
};

export type RuntimeResourceDeclaration = {
  kind: "knowledge" | "tool";
  objectId: string;
  required: boolean;
};

const keyString = z.string().max(120);

const accessModeSchema = z.enum([
  "public",
  "case_token",
  "identity_verification",
  "authenticated",
  "staff_handoff",
]);

const dataClassificationSchema = z.enum(["public", "personal", "sensitive"]);

const documentVisibilitySchema = z.enum(["none", "adapter_explicit"]);

const fallbackSchema = z.enum(["deny", "staff_handoff"]);

export const operationAccessPolicySchema = z
  .object({
    operation: keyString,
    mode: accessModeSchema,
    lookupKeys: z.array(keyString).max(100),
    fieldSensitivity: z.record(keyString, dataClassificationSchema),
    publicProjection: z.array(keyString).max(100),
    documentVisibility: documentVisibilitySchema,
    consentPurpose: keyString.nullable(),
    adapterPolicyRef: keyString.nullable(),
    fallback: fallbackSchema,
  })
  .strict()
  .superRefine((policy, ctx) => {
    for (const field of policy.publicProjection) {
      if (policy.fieldSensitivity[field] === "sensitive") {
        ctx.addIssue({
          code: "custom",
          path: ["publicProjection"],
          message: `Field '${field}' is sensitive and cannot be in public projection`,
        });
      }
    }
    if (policy.publicProjection.length > 0 && policy.documentVisibility !== "adapter_explicit") {
      ctx.addIssue({
        code: "custom",
        path: ["documentVisibility"],
        message: "adapter_explicit is required when publicProjection is non-empty",
      });
    }
    if (policy.documentVisibility === "adapter_explicit" && !policy.adapterPolicyRef) {
      ctx.addIssue({
        code: "custom",
        path: ["adapterPolicyRef"],
        message: "adapterPolicyRef is required when documentVisibility is adapter_explicit",
      });
    }
  });

const resourceKindSchema = z.enum(["knowledge", "tool"]);

export const runtimeResourceDeclarationSchema = z
  .object({
    kind: resourceKindSchema,
    objectId: z.string().min(1),
    required: z.boolean(),
  })
  .strict();

const SAFE_DEFAULT: OperationAccessPolicy = {
  operation: "",
  mode: "staff_handoff",
  lookupKeys: [],
  fieldSensitivity: {},
  publicProjection: [],
  documentVisibility: "none",
  consentPurpose: null,
  adapterPolicyRef: null,
  fallback: "deny",
};

export function resolveAccessPolicy(
  policies: readonly OperationAccessPolicy[],
  operation: string,
): OperationAccessPolicy {
  const match = policies.find((p) => p.operation === operation);
  if (match) return match;
  return { ...SAFE_DEFAULT, operation };
}
