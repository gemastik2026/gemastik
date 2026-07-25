import "server-only";

import { deriveSessionWorkspaceKey } from "@/lib/lightrag/keys";
import type { LightRagClient } from "@/lib/lightrag/client";

export type FieldDescriptor = {
  fieldKey: string;
  label: string;
  fieldType: string;
};

export type SuggestFieldsInput = {
  allowedAttachments: Array<{ id: string; state: string; displayName: string }>;
  fieldDescriptors: FieldDescriptor[];
  secret: string;
  conversationId: string;
  client: LightRagClient;
  vaultPut: (fieldKey: string, value: string) => Promise<string>;
  signal?: AbortSignal;
};

export type SuggestedField = {
  fieldKey: string;
  maskedValue: string;
};

function maskFieldValue(fieldKey: string, value: string): string {
  if (fieldKey === "nik" && /^\d{16}$/.test(value)) {
    return "************" + value.slice(-4);
  }
  if (fieldKey === "email" && value.includes("@")) {
    const [local, domain] = value.split("@");
    const domainParts = domain.split(".");
    const tld = domainParts.pop() ?? "";
    const rest = domainParts.join(".");
    const domainMasked =
      rest.length > 3
        ? "***" + rest.slice(3)
        : "***" + rest.slice(rest.length);
    return local[0] + "***@" + domainMasked + "." + tld;
  }
  if (fieldKey === "phone") {
    return "****" + value.slice(-4);
  }
  return "Tersimpan dengan aman";
}

export async function suggestFieldsFromAttachments(
  input: SuggestFieldsInput,
): Promise<SuggestedField[]> {
  const { allowedAttachments, fieldDescriptors, secret, conversationId, client, vaultPut, signal } = input;
  const workspaceKey = deriveSessionWorkspaceKey({ secret, conversationId });

  const fieldLabels = fieldDescriptors.map((f) => f.label).join(", ");
  const query = `Ekstrak informasi berikut dari dokumen: ${fieldLabels}. Respon dalam format JSON dengan key sesuai fieldKey.`;

  let text = "";
  for await (const event of client.queryStream(workspaceKey, query, signal)) {
    if (event.type === "token") {
      text += event.delta;
    }
  }

  const jsonMatch = text.match(/\{[\s\S]*\}/);
  if (!jsonMatch) return [];

  const allowedKeys = new Set(fieldDescriptors.map((f) => f.fieldKey));
  const results: SuggestedField[] = [];

  try {
    const parsed = JSON.parse(jsonMatch[0]);
    for (const [key, value] of Object.entries(parsed)) {
      if (!allowedKeys.has(key)) continue;
      if (typeof value !== "string" || value.length === 0) continue;
      const ref = await vaultPut(key, value);
      results.push({ fieldKey: key, maskedValue: maskFieldValue(key, value) });
    }
  } catch {
    return [];
  }

  return results;
}
