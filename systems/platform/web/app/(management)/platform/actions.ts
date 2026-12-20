"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requirePlatformAdmin } from "@/lib/auth/access";
import { apiServerRequest } from "@/lib/api/server-request";

type ActionResult = { ok: true } | { ok: false; error: string };

const idInput = z.uuid();

function formValue(formData: FormData, name: string) {
  const value = formData.get(name);
  return typeof value === "string" ? value : "";
}

function safeError(error: unknown) {
  if (error instanceof z.ZodError) return "Data yang diisi belum valid.";
  return "Operasi tidak dapat diproses. Silakan coba lagi.";
}

const institutionMemberErrors: Record<string, string> = {
  ACCOUNT_EXISTS: "Email sudah terdaftar",
  INSTITUTION_INACTIVE: "Instansi tidak aktif. Aktifkan instansi terlebih dahulu.",
  INSTITUTION_NOT_FOUND: "Instansi tidak ditemukan.",
};

const logoTypes = {
  "image/png": {
    extension: "png",
    signature: (bytes: Uint8Array) =>
      bytes.length >= 8 &&
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47 &&
      bytes[4] === 0x0d &&
      bytes[5] === 0x0a &&
      bytes[6] === 0x1a &&
      bytes[7] === 0x0a,
  },
  "image/jpeg": {
    extension: "jpg",
    signature: (bytes: Uint8Array) =>
      bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff,
  },
  "image/webp": {
    extension: "webp",
    signature: (bytes: Uint8Array) =>
      bytes.length >= 12 &&
      String.fromCharCode(...bytes.slice(0, 4)) === "RIFF" &&
      String.fromCharCode(...bytes.slice(8, 12)) === "WEBP",
  },
} as const;

type LogoContentType = keyof typeof logoTypes;

function isLogoContentType(value: string): value is LogoContentType {
  return Object.hasOwn(logoTypes, value);
}

async function parseLogo(file: FormDataEntryValue | null) {
  if (!(file instanceof File) || file.size === 0)
    throw new Error("Pilih berkas logo terlebih dahulu.");
  if (file.size > 2 * 1024 * 1024) throw new Error("Ukuran logo maksimal 2 MiB.");
  if (!isLogoContentType(file.type)) throw new Error("Format logo harus PNG, JPEG, atau WebP.");
  const contentType: LogoContentType = file.type;
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!logoTypes[contentType].signature(bytes))
    throw new Error("Isi berkas logo tidak sesuai dengan formatnya.");
  return { bytes, contentType, extension: logoTypes[contentType].extension };
}

export async function createInstitution(formData: FormData): Promise<ActionResult> {
  await requirePlatformAdmin();
  try {
    const result = await apiServerRequest("/api/platform/institutions", {
      method: "POST",
      body: {
        name: formValue(formData, "name"),
        slug: formValue(formData, "slug"),
      },
    });
    if (!result.ok) throw new Error(result.error ?? "INSTITUTION_CREATE_FAILED");
    revalidatePath("/platform");
    revalidatePath("/platform/institutions");
    return { ok: true };
  } catch (error) {
    return { ok: false, error: safeError(error) };
  }
}

export async function setInstitutionStatus(formData: FormData): Promise<ActionResult> {
  await requirePlatformAdmin();
  try {
    const institutionId = idInput.parse(formValue(formData, "institutionId"));
    const result = await apiServerRequest(`/api/platform/institutions/${institutionId}/status`, {
      method: "PATCH",
      body: { status: formValue(formData, "status") },
    });
    if (!result.ok) throw new Error(result.error ?? "INSTITUTION_STATUS_FAILED");
    revalidatePath("/platform");
    revalidatePath("/platform/institutions");
    revalidatePath(`/platform/institutions/${institutionId}`);
    return { ok: true };
  } catch (error) {
    return { ok: false, error: safeError(error) };
  }
}

export async function updateInstitutionLogo(formData: FormData): Promise<ActionResult> {
  await requirePlatformAdmin();
  try {
    const institutionId = idInput.parse(formValue(formData, "institutionId"));
    const logo = await parseLogo(formData.get("logo"));
    const result = await apiServerRequest(`/api/platform/institutions/${institutionId}/logo`, {
      method: "POST",
      body: {
        contentType: logo.contentType,
        contentBase64: Buffer.from(logo.bytes).toString("base64"),
      },
    });
    if (!result.ok) throw new Error(result.error ?? "LOGO_UPDATE_FAILED");
    revalidatePath("/platform");
    revalidatePath("/platform/institutions");
    revalidatePath(`/platform/institutions/${institutionId}`);
    revalidatePath(`/workspace/${institutionId}`, "layout");
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : safeError(error) };
  }
}

export async function createInstitutionAdmin(formData: FormData): Promise<ActionResult> {
  await requirePlatformAdmin();
  try {
    const institutionId = idInput.parse(formValue(formData, "institutionId"));
    const result = await apiServerRequest(`/api/platform/institutions/${institutionId}/members`, {
      method: "POST",
      body: {
        displayName: formValue(formData, "displayName"),
        email: formValue(formData, "email"),
        password: formValue(formData, "password"),
      },
    });
    if (!result.ok) {
      const message = result.error ? institutionMemberErrors[result.error] : undefined;
      if (message) return { ok: false, error: message };
      throw new Error(result.error ?? "INSTITUTION_MEMBER_CREATE_FAILED");
    }
    revalidatePath("/platform");
    revalidatePath("/platform/institutions");
    revalidatePath(`/platform/institutions/${institutionId}`);
    return { ok: true };
  } catch (error) {
    return { ok: false, error: safeError(error) };
  }
}

export async function setMemberStatus(formData: FormData): Promise<ActionResult> {
  await requirePlatformAdmin();
  try {
    const institutionId = idInput.parse(formValue(formData, "institutionId"));
    const memberId = idInput.parse(formValue(formData, "memberId"));
    const result = await apiServerRequest(
      `/api/platform/institutions/${institutionId}/members/${memberId}/status`,
      {
        method: "POST",
        body: { status: formValue(formData, "status") },
      },
    );
    if (!result.ok) throw new Error(result.error ?? "MEMBER_STATUS_FAILED");
    revalidatePath(`/platform/institutions/${institutionId}`);
    return { ok: true };
  } catch (error) {
    return { ok: false, error: safeError(error) };
  }
}
