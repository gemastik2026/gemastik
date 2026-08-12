"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { appendAuditEvent } from "@/lib/audit/service";
import { requirePlatformAdmin } from "@/lib/auth/access";
import {
  createInstitutionService,
  createProductionInstitutionAdminPort,
} from "@/lib/institutions/service";
import { INSTITUTION_LOGO_BUCKET } from "@/lib/institutions/logo";
import { createAdminSupabase } from "@/lib/supabase/admin";

type ActionResult = { ok: true } | { ok: false; error: string };

const idInput = z.uuid();

function formValue(formData: FormData, name: string) {
  return typeof formData.get(name) === "string" ? String(formData.get(name)) : "";
}

function safeError(error: unknown) {
  if (error instanceof z.ZodError) return "Data yang diisi belum valid.";
  return "Operasi tidak dapat diproses. Silakan coba lagi.";
}

function service() {
  return createInstitutionService(createProductionInstitutionAdminPort());
}

const logoTypes = {
  "image/png": { extension: "png", signature: (bytes: Uint8Array) => bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a },
  "image/jpeg": { extension: "jpg", signature: (bytes: Uint8Array) => bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff },
  "image/webp": { extension: "webp", signature: (bytes: Uint8Array) => bytes.length >= 12 && String.fromCharCode(...bytes.slice(0, 4)) === "RIFF" && String.fromCharCode(...bytes.slice(8, 12)) === "WEBP" },
} as const;

type LogoContentType = keyof typeof logoTypes;

async function parseLogo(file: FormDataEntryValue | null) {
  if (!(file instanceof File) || file.size === 0) throw new Error("Pilih berkas logo terlebih dahulu.");
  if (file.size > 2 * 1024 * 1024) throw new Error("Ukuran logo maksimal 2 MiB.");
  if (!(file.type in logoTypes)) throw new Error("Format logo harus PNG, JPEG, atau WebP.");
  const contentType = file.type as LogoContentType;
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!logoTypes[contentType].signature(bytes)) throw new Error("Isi berkas logo tidak sesuai dengan formatnya.");
  return { file, contentType, extension: logoTypes[contentType].extension };
}

export async function createInstitution(formData: FormData): Promise<ActionResult> {
  const actor = await requirePlatformAdmin();
  try {
    await service().create({
      name: formValue(formData, "name"),
      slug: formValue(formData, "slug"),
    }, actor);
    revalidatePath("/platform");
    revalidatePath("/platform/institutions");
    return { ok: true };
  } catch (error) {
    return { ok: false, error: safeError(error) };
  }
}

export async function setInstitutionStatus(formData: FormData): Promise<ActionResult> {
  const actor = await requirePlatformAdmin();
  try {
    const institutionId = idInput.parse(formValue(formData, "institutionId"));
    await service().setStatus(institutionId, formValue(formData, "status"), actor);
    revalidatePath("/platform");
    revalidatePath("/platform/institutions");
    revalidatePath(`/platform/institutions/${institutionId}`);
    return { ok: true };
  } catch (error) {
    return { ok: false, error: safeError(error) };
  }
}

export async function updateInstitutionLogo(formData: FormData): Promise<ActionResult> {
  const actor = await requirePlatformAdmin();
  let uploadedPath: string | null = null;
  let persisted = false;
  try {
    const institutionId = idInput.parse(formValue(formData, "institutionId"));
    const logo = await parseLogo(formData.get("logo"));
    const supabase = createAdminSupabase();
    const { data: institution, error: institutionError } = await supabase
      .from("institutions")
      .select("id,slug,logo_path")
      .eq("id", institutionId)
      .maybeSingle();
    if (institutionError || !institution) throw new Error("Instansi tidak ditemukan.");

    uploadedPath = `${institution.id}/${crypto.randomUUID()}.${logo.extension}`;
    const { error: uploadError } = await supabase.storage
      .from(INSTITUTION_LOGO_BUCKET)
      .upload(uploadedPath, logo.file, {
        cacheControl: "31536000",
        contentType: logo.contentType,
        upsert: false,
      });
    if (uploadError) throw new Error("Logo tidak dapat diunggah.");

    const { error: updateError } = await supabase
      .from("institutions")
      .update({ logo_path: uploadedPath })
      .eq("id", institution.id);
    if (updateError) throw new Error("Logo tidak dapat disimpan.");
    persisted = true;

    if (institution.logo_path) {
      await supabase.storage.from(INSTITUTION_LOGO_BUCKET).remove([institution.logo_path]);
    }
    await appendAuditEvent({
      actorId: actor.id,
      actorKind: "platform_admin",
      action: "institution.logo_changed",
      objectType: "institution",
      objectId: institution.id,
      result: "success",
      metadata: { path: uploadedPath },
      ownerScope: "institution",
      institutionId: institution.id,
    }).catch(() => undefined);

    revalidatePath("/platform");
    revalidatePath("/platform/institutions");
    revalidatePath(`/platform/institutions/${institution.id}`);
    revalidatePath(`/workspace/${institution.slug}`, "layout");
    return { ok: true };
  } catch (error) {
    if (uploadedPath && !persisted) {
      await createAdminSupabase().storage.from(INSTITUTION_LOGO_BUCKET).remove([uploadedPath]);
    }
    return { ok: false, error: error instanceof Error ? error.message : safeError(error) };
  }
}

export async function inviteInstitutionAdmin(formData: FormData): Promise<ActionResult> {
  const actor = await requirePlatformAdmin();
  try {
    const institutionId = idInput.parse(formValue(formData, "institutionId"));
    await service().invite(institutionId, { email: formValue(formData, "email") }, actor);
    revalidatePath(`/platform/institutions/${institutionId}`);
    return { ok: true };
  } catch (error) {
    return { ok: false, error: safeError(error) };
  }
}

export async function setMemberStatus(formData: FormData): Promise<ActionResult> {
  const actor = await requirePlatformAdmin();
  try {
    const institutionId = idInput.parse(formValue(formData, "institutionId"));
    const memberId = idInput.parse(formValue(formData, "memberId"));
    await service().setMemberStatus(
      institutionId,
      memberId,
      formValue(formData, "status"),
      actor,
    );
    revalidatePath(`/platform/institutions/${institutionId}`);
    return { ok: true };
  } catch (error) {
    return { ok: false, error: safeError(error) };
  }
}
