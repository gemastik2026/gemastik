import { describe, expect, it } from "vitest";
import {
  extractStatusLookupInput,
  parseStatusLookupResponse,
  renderStatusLookupResponse,
} from "@/lib/gov-agent/status-lookup";

describe("Gov-Agent status lookup projection", () => {
  it("extracts the ticket from a natural status request", () => {
    expect(extractStatusLookupInput(
      "Tolong cek status permohonan saya dengan nomor registrasi 025/PPID/VIII/2026.",
    )).toEqual({ ticket_number: "025/PPID/VIII/2026" });
  });

  it("renders the exact ticket returned by PPID", () => {
    const response = parseStatusLookupResponse({
      status: "success",
      result: {
        structuredContent: {
          success: true,
          data: [{
            record_type: "information_request",
            ticket_number: "025/PPID/VIII/2026",
            parent_ticket_number: null,
            rincian_informasi: "Proyek jalan",
            objection_type: null,
            objection_reason: null,
            status: "pending",
            created_at: "2026-08-13T00:00:00+00:00",
            processed_at: null,
            admin_response: null,
            rejection_reason: null,
          }],
        },
      },
    });

    const text = renderStatusLookupResponse(response);
    expect(text).toContain("025/PPID/VIII/2026");
    expect(text).not.toContain("202CK");
    expect(text).toContain("Pending (Menunggu)");
  });

  it("does not treat a missing credential as a PPID result", () => {
    expect(extractStatusLookupInput("Tolong cek status permohonan saya.")).toBeNull();
    expect(parseStatusLookupResponse({ status: "success", result: {} })).toEqual({ kind: "error" });
  });
});
