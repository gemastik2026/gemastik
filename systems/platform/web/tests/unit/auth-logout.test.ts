import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  apiServerRequest: vi.fn(),
  redirect: vi.fn(),
}));

vi.mock("@/lib/api/server-request", () => ({
  apiServerRequest: mocks.apiServerRequest,
}));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));

import { logout } from "@/lib/auth/actions";

describe("management logout", () => {
  beforeEach(() => vi.clearAllMocks());

  it("ends the NestJS session before redirecting to login", async () => {
    mocks.apiServerRequest.mockResolvedValue({
      ok: true,
      status: 200,
      data: { ok: true },
      error: null,
    });
    await logout();
    expect(mocks.apiServerRequest).toHaveBeenCalledWith("/api/auth/logout", { method: "POST" });
    expect(mocks.redirect).toHaveBeenCalledWith("/login?logout=success");
    expect(mocks.apiServerRequest.mock.invocationCallOrder[0]).toBeLessThan(
      requiredValue(mocks.redirect.mock.invocationCallOrder[0]),
    );
  });

  it("does not claim logout success when the API fails", async () => {
    mocks.apiServerRequest.mockResolvedValue({
      ok: false,
      status: 503,
      data: null,
      error: "API_UNAVAILABLE",
    });
    await expect(logout()).rejects.toThrow("Sesi tidak dapat diakhiri.");
    expect(mocks.redirect).not.toHaveBeenCalled();
  });
});

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}
