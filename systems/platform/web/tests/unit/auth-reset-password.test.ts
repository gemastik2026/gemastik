import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  apiServerRequest: vi.fn(),
}));

vi.mock("@/lib/api/server-request", () => ({
  apiServerRequest: mocks.apiServerRequest,
}));

import { requestPasswordReset } from "@/lib/auth/actions";

describe("requestPasswordReset", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("reports a safe error when the API cannot create the recovery request", async () => {
    mocks.apiServerRequest.mockResolvedValue({
      ok: false,
      status: 503,
      data: null,
      error: "API_UNAVAILABLE",
    });
    const form = new FormData();
    form.set("email", "admin@example.go.id");

    await expect(requestPasswordReset(form)).resolves.toEqual({
      error: "Email pemulihan tidak dapat dikirim. Coba lagi nanti.",
    });
  });

  it("does not reveal whether the account exists", async () => {
    mocks.apiServerRequest.mockResolvedValue({
      ok: true,
      status: 202,
      data: { accepted: true },
      error: null,
    });
    const form = new FormData();
    form.set("email", "unknown@example.go.id");

    await expect(requestPasswordReset(form)).resolves.toEqual({
      success: "Jika akun terdaftar, email pemulihan telah dikirim.",
    });
  });
});
