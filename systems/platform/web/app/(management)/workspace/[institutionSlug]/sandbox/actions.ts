"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireInstitutionAdmin } from "@/lib/auth/access";
import { confirmSandboxMutation, runSandbox } from "@/lib/sandbox/orchestrator";
import { sandboxTargetSchema } from "@/lib/sandbox/types";

const uuid = z.uuid();
const runSchema = z.object({
  agentId: uuid,
  target: sandboxTargetSchema,
  versionId: uuid.optional(),
  scenarioId: uuid.optional(),
  input: z.string().trim().min(1).max(8_000),
}).superRefine((input, context) => {
  if (input.target === "draft" && input.versionId) {
    context.addIssue({ code: "custom", path: ["versionId"], message: "Draf tidak boleh membawa ID versi." });
  }
});
const confirmationSchema = z.object({ runId: uuid, idempotencyKey: uuid });

export type RunSandboxActionInput = z.input<typeof runSchema>;
export type ConfirmSandboxMutationActionInput = z.input<typeof confirmationSchema>;

export async function runSandboxAction(institutionSlug: string, rawInput: RunSandboxActionInput) {
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  const input = runSchema.parse(rawInput);
  const result = await runSandbox({
    ...input,
    actorId: actor.id,
    institutionId: membership.institutionId,
  });
  revalidatePath(`/workspace/${institutionSlug}/sandbox`);
  return result;
}

export async function confirmSandboxMutationAction(institutionSlug: string, rawInput: ConfirmSandboxMutationActionInput) {
  const { actor, membership } = await requireInstitutionAdmin(institutionSlug);
  const input = confirmationSchema.parse(rawInput);
  const result = await confirmSandboxMutation({
    ...input,
    actorId: actor.id,
    institutionId: membership.institutionId,
  });
  revalidatePath(`/workspace/${institutionSlug}/sandbox`);
  return result;
}
