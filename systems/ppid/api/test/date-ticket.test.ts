import { describe, expect, it } from "vitest";
import { informationTicketNumber, objectionTicketNumber } from "../src/common/date-ticket";

describe("nomor tiket PPID", () => {
  it("memetakan Januari dan Desember ke bulan Romawi yang benar", () => {
    expect(informationTicketNumber(1, new Date("2027-01-01T00:00:00Z"))).toBe("001/PPID/I/2027");
    expect(objectionTicketNumber(12, new Date("2026-12-15T00:00:00Z"))).toBe("012/KBR/XII/2026");
  });

  it("menggeser batas hari memakai zona waktu Jakarta", () => {
    expect(informationTicketNumber(3, new Date("2027-01-31T18:00:00Z"))).toBe("003/PPID/II/2027");
  });
});
