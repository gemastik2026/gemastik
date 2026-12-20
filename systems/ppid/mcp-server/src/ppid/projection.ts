import type { LookupOutput, SafeStatus } from "./client.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const FORBIDDEN_FIELDS = new Set([
  "nik",
  "alamat",
  "email",
  "no_telpon",
  "file_url",
  "credential",
  "password",
  "token",
  "authorization",
]);

export function assertSafeOutput(obj: unknown, path = "$"): void {
  if (obj === null || obj === undefined) return;
  if (Array.isArray(obj)) {
    for (let i = 0; i < obj.length; i++) {
      assertSafeOutput(obj[i], `${path}[${String(i)}]`);
    }
    return;
  }
  if (isRecord(obj)) {
    const record = obj;
    for (const key of Object.keys(record)) {
      if (FORBIDDEN_FIELDS.has(key)) {
        throw new Error(`SAFETY: forbidden field '${key}' at ${path}`);
      }
      assertSafeOutput(record[key], `${path}.${key}`);
    }
  }
}

export function projectSafeStatus(raw: SafeStatus): SafeStatus {
  return {
    record_type: raw.record_type,
    ticket_number: raw.ticket_number,
    parent_ticket_number: raw.parent_ticket_number,
    rincian_informasi: raw.rincian_informasi,
    objection_type: raw.objection_type,
    objection_reason: raw.objection_reason,
    status: raw.status,
    created_at: raw.created_at,
    first_responded_at: raw.first_responded_at,
    processed_at: raw.processed_at,
    admin_response: raw.admin_response,
    rejection_reason: raw.rejection_reason,
  };
}

export function projectSafeStatusPage(raw: LookupOutput): LookupOutput {
  return {
    ...raw,
    items: raw.items.map(projectSafeStatus),
  };
}
