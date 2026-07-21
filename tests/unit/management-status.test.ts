import { describe, expect, it } from "vitest";
import { projectManagementStatus } from "@/lib/management/status";

describe("management status projection", () => {
  it.each([
    ["healthy", "Sehat", "success"],
    ["processing", "Diproses", "information"],
    ["failed", "Gagal", "danger"],
    ["blocked", "Terblokir", "warning"],
    ["unavailable", "Tidak tersedia", "danger"],
    ["unknown", "Tidak pasti", "warning"],
  ] as const)("projects %s to visible label %s and tone %s", (status, label, tone) => {
    expect(projectManagementStatus(status)).toMatchObject({ label, tone });
  });
});
