export type StatusLookupInput =
  | { ticket_number: string }
  | { nik: string };

type StatusRecord = {
  record_type: "information_request" | "objection";
  ticket_number: string;
  parent_ticket_number: string | null;
  status: string;
  created_at: string;
  processed_at: string | null;
};

export type StatusLookupResponse =
  | { kind: "success"; records: StatusRecord[] }
  | { kind: "not_found" }
  | { kind: "error" };

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function envelopeFrom(value: unknown): Record<string, unknown> | null {
  const record = asRecord(value);
  if (!record) return null;
  if (typeof record.success === "boolean") return record;

  const structuredContent = asRecord(record.structuredContent);
  if (structuredContent) return envelopeFrom(structuredContent);

  if (Array.isArray(record.content)) {
    for (const block of record.content) {
      const item = asRecord(block);
      if (item?.type !== "text" || typeof item.text !== "string") continue;
      try {
        const parsed = JSON.parse(item.text) as unknown;
        const envelope = envelopeFrom(parsed);
        if (envelope) return envelope;
      } catch {
        // Continue looking for a structured content block.
      }
    }
  }

  return null;
}

function safeStatusRecord(value: unknown): StatusRecord | null {
  const record = asRecord(value);
  if (!record) return null;
  if (
    (record.record_type !== "information_request" && record.record_type !== "objection")
    || typeof record.ticket_number !== "string"
    || typeof record.status !== "string"
    || typeof record.created_at !== "string"
    || (record.parent_ticket_number !== null && typeof record.parent_ticket_number !== "string")
    || (record.processed_at !== null && typeof record.processed_at !== "string")
  ) return null;

  return {
    record_type: record.record_type,
    ticket_number: record.ticket_number,
    parent_ticket_number: record.parent_ticket_number,
    status: record.status,
    created_at: record.created_at,
    processed_at: record.processed_at,
  };
}

/**
 * Converts the raw MCP call result into a bounded, typed status projection.
 * The renderer below only receives the ticket returned by PPID, never the
 * ticket text reconstructed by the language model.
 */
export function parseStatusLookupResponse(value: unknown): StatusLookupResponse {
  const result = asRecord(value);
  if (result?.status !== "success") return { kind: "error" };

  const envelope = envelopeFrom(result.result);
  if (!envelope || envelope.success !== true || !Array.isArray(envelope.data)) {
    return { kind: "error" };
  }

  const records = envelope.data.map(safeStatusRecord);
  if (records.some((record) => record === null)) return { kind: "error" };
  const safeRecords = records as StatusRecord[];
  return safeRecords.length === 0
    ? { kind: "not_found" }
    : { kind: "success", records: safeRecords };
}

const statusLabels: Record<string, string> = {
  pending: "Pending (Menunggu)",
  submitted: "Submitted (Terdaftar)",
  processing: "Processing (Diproses)",
  processed: "Processed (Selesai Diproses)",
  approved: "Approved (Disetujui)",
  rejected: "Rejected (Ditolak)",
};

function displayStatus(value: string): string {
  return statusLabels[value.trim().toLowerCase()] ?? value;
}

export function renderStatusLookupResponse(response: StatusLookupResponse): string {
  if (response.kind === "not_found") {
    return "Saya tidak menemukan permohonan dengan nomor atau identitas yang diberikan pada sistem PPID.";
  }
  if (response.kind === "error") {
    return "Maaf, status permohonan belum dapat diambil dari sistem PPID saat ini.";
  }

  return response.records.map((record) => {
    const subject = record.record_type === "objection"
      ? "keberatan"
      : "permohonan informasi";
    const lines = [
      `Status ${subject} dengan nomor registrasi **${record.ticket_number}** saat ini adalah **${displayStatus(record.status)}**.`,
      `Tanggal terdaftar: ${record.created_at}.`,
    ];
    if (record.parent_ticket_number) {
      lines.push(`Nomor permohonan terkait: ${record.parent_ticket_number}.`);
    }
    if (record.processed_at) {
      lines.push(`Tanggal diproses: ${record.processed_at}.`);
    }
    return lines.join("\n");
  }).join("\n\n");
}

const ticketPattern = /\b(?:[A-Z0-9]{1,20}\/){2,3}[A-Z0-9][A-Z0-9/_-]{0,20}\b/i;
const labelledTicketPattern = /(?:nomor\s+(?:registrasi|tiket|permohonan)|tiket)\s*(?:adalah|nya|:)?\s*([A-Z0-9][A-Z0-9/_-]{1,49})/i;
const invalidTicketCandidates = new Set(["saya", "dengan", "yang", "ini", "itu"]);

/** Extracts only explicit lookup credentials; it never invents a credential. */
export function extractStatusLookupInput(text: string): StatusLookupInput | null {
  const structuredTicket = text.match(ticketPattern)?.[0];
  if (structuredTicket) return { ticket_number: structuredTicket.replace(/[.,;:]+$/, "") };

  const labelledTicket = text.match(labelledTicketPattern)?.[1];
  if (labelledTicket && !invalidTicketCandidates.has(labelledTicket.toLowerCase())) {
    return { ticket_number: labelledTicket.replace(/[.,;:]+$/, "") };
  }

  const nik = text.match(/(?<!\d)\d{16}(?!\d)/)?.[0];
  return nik ? { nik } : null;
}

export const STATUS_LOOKUP_MISSING_INPUT_MESSAGE =
  "Mohon berikan nomor registrasi/tiket atau NIK agar saya dapat mengecek status pada sistem PPID.";
