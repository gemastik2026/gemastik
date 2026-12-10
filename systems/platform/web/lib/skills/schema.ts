import { z } from "zod";
import { GENERATION_MODEL } from "@/lib/ai/types";

export const SKILL_PACKAGE_LIMITS = Object.freeze({
  archiveBytes: 50 * 1024 * 1024,
  maxFileBytes: 25 * 1024 * 1024,
  expandedBytes: 100 * 1024 * 1024,
  files: 500,
  pathSegments: 20,
});

export const skillNameSchema = z
  .string()
  .min(1, "Nama Skill wajib diisi.")
  .max(64, "Nama Skill maksimal 64 karakter.")
  .regex(
    /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
    "Nama Skill hanya boleh berisi huruf kecil, angka, dan hyphen.",
  );

export const skillDescriptionSchema = z
  .string()
  .trim()
  .min(1, "Description Skill wajib diisi.")
  .max(1_024, "Description Skill maksimal 1.024 karakter.");

export const skillInstructionsSchema = z
  .string()
  // Agent Skills does not impose the old six-thousand-character ceiling.
  // Package validation still bounds the value by the per-file limit.
  .max(SKILL_PACKAGE_LIMITS.maxFileBytes, "Instruksi Skill melebihi batas ukuran file.");

export const normalizedSkillPathSchema = z
  .string()
  .min(1)
  .max(1_024)
  .refine((value) => !value.includes("\0"), "Path mengandung NUL.")
  .refine((value) => !/^(?:\/|[a-zA-Z]:[\\/])/.test(value), "Path absolut tidak diizinkan.")
  .refine(
    (value) => value.split("/").every((segment) => segment !== ".." && segment !== ""),
    "Path traversal tidak diizinkan.",
  )
  .refine(
    (value) => value.split("/").length <= SKILL_PACKAGE_LIMITS.pathSegments,
    "Kedalaman path melebihi 20 segmen.",
  );

export const skillPackageFileSchema = z
  .object({
    id: z.uuid(),
    path: normalizedSkillPathSchema,
    mimeType: z.string().min(1).max(255),
    byteSize: z.number().int().min(0).max(SKILL_PACKAGE_LIMITS.expandedBytes),
    checksum: z.string().regex(/^[a-f0-9]{64}$/),
    isText: z.boolean(),
    text: z.string().nullable(),
    stagedFileToken: z.uuid().nullable(),
  })
  .strict()
  .superRefine((file, context) => {
    if (file.isText !== (file.text !== null)) {
      context.addIssue({
        code: "custom",
        path: ["text"],
        message: "Konten teks tidak sesuai penanda file.",
      });
    }
  });

export const skillCommitInputSchema = z.object({
  agentId: z.uuid(),
  skillId: z.uuid().nullable(),
  // Creation has no existing Skill row and therefore uses lock version 0;
  // edits use the persisted positive lock version.
  expectedLockVersion: z.number().int().nonnegative(),
  source: z.enum(["manual", "ai", "import", "duplicate", "evaluation", "migration"]),
  modelName: z.literal(GENERATION_MODEL).nullable(),
  files: z.array(skillPackageFileSchema).min(1).max(SKILL_PACKAGE_LIMITS.files),
});

export const skillFileOriginSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("stored"),
    fileId: z.uuid(),
    checksum: z.string().regex(/^[a-f0-9]{64}$/),
  }),
  z.object({ kind: z.literal("inline") }),
  z.object({
    kind: z.literal("workspace"),
    sessionId: z.string().min(16).max(128),
    checksum: z.string().regex(/^[a-f0-9]{64}$/),
  }),
  z.object({
    kind: z.literal("import"),
    importId: z.uuid(),
    sourcePath: z.string().min(1),
    checksum: z.string().regex(/^[a-f0-9]{64}$/),
  }),
]);

export const skillWorkingFileSchema = skillPackageFileSchema.extend({
  origin: skillFileOriginSchema,
});

export const skillValidationIssueSchema = z.object({
  code: z.string(),
  message: z.string(),
  path: z.string().nullable(),
});

export const skillValidationResultSchema = z.object({
  status: z.enum(["valid", "warning", "invalid"]),
  errors: z.array(skillValidationIssueSchema),
  warnings: z.array(skillValidationIssueSchema),
});

export const skillImportPreviewSchema = z.object({
  importId: z.uuid(),
  kind: z.enum(["entrypoint", "package"]),
  files: z.array(skillWorkingFileSchema),
  validation: skillValidationResultSchema,
  rootChecksum: z.string().regex(/^[a-f0-9]{64}$/),
});
