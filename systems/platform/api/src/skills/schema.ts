import { z } from "zod";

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
  .max(SKILL_PACKAGE_LIMITS.maxFileBytes, "Instruksi Skill melebihi batas ukuran file.");
