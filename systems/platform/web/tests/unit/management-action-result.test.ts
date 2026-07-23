import { describe, expect, it } from "vitest";
import { managementFailure, managementSuccess } from "@/lib/management/action-result";

describe("management action outcomes", () => {
  it("returns typed success data only after a confirmed operation", () => {
    expect(managementSuccess("Tersimpan.", { lockVersion: 4 })).toEqual({
      status: "success",
      message: "Tersimpan.",
      data: { lockVersion: 4 },
    });
  });

  it.each(["validation", "conflict", "blocked", "unavailable", "unknown"] as const)(
    "keeps %s distinct from success",
    (status) => {
      expect(managementFailure(status, "Operasi belum selesai.")).toEqual({
        status,
        message: "Operasi belum selesai.",
      });
    },
  );
});
