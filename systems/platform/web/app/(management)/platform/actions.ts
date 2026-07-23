"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requirePlatformAdmin } from "@/lib/auth/access";
import {
  createInstitutionService,
  createProductionInstitutionAdminPort,
} from "@/lib/institutions/service";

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

export async function createInstitution(formData: FormData): Promise<ActionResult> {
  const actor = await requirePlatformAdmin();
  try {
    await service().create({
      name: formValue(formData, "name"),
      slug: formValue(formData, "slug"),
    }, actor);
    revalidatePath("/platform");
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
    revalidatePath(`/platform/institutions/${institutionId}`);
    return { ok: true };
  } catch (error) {
    return { ok: false, error: safeError(error) };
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
