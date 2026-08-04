import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  resetPasswordForEmail: vi.fn(),
}));

vi.mock("@/lib/env", () => ({
  serverEnv: () => ({ APP_URL: "http://localhost:3000" }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createServerSupabase: vi.fn().mockResolvedValue({
    auth: { resetPasswordForEmail: mocks.resetPasswordForEmail },
  }),
}));

import { requestPasswordReset } from "@/lib/auth/actions";

describe("requestPasswordReset", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("reports a safe error when Supabase cannot create the recovery request", async () => {
    mocks.resetPasswordForEmail.mockResolvedValue({
      error: { message: "SMTP unavailable" },
    });
    const form = new FormData();
    form.set("email", "admin@example.go.id");

    await expect(requestPasswordReset(form)).resolves.toEqual({
      error: "Email pemulihan tidak dapat dikirim. Coba lagi nanti.",
    });
  });
});
