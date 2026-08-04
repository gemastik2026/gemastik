import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/actions", () => ({
  requestPasswordReset: vi.fn(),
}));

import { ResetPasswordForm } from "@/components/auth/reset-password-form";
import { requestPasswordReset } from "@/lib/auth/actions";

describe("ResetPasswordForm", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("reports an invalid email with an accessible field error", async () => {
    const user = userEvent.setup();
    render(<ResetPasswordForm />);

    const email = screen.getByLabelText("Email");
    await user.click(screen.getByRole("button", { name: "Kirim tautan pemulihan" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Masukkan alamat email yang valid.",
    );
    expect(email).toHaveAttribute("aria-invalid", "true");
  });

  it("renders a server-side delivery error instead of claiming success", async () => {
    vi.mocked(requestPasswordReset).mockResolvedValue({
      error: "Email pemulihan tidak dapat dikirim. Coba lagi nanti.",
    });
    const user = userEvent.setup();
    render(<ResetPasswordForm />);

    await user.type(screen.getByLabelText("Email"), "admin@example.go.id");
    await user.click(screen.getByRole("button", { name: "Kirim tautan pemulihan" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Email pemulihan tidak dapat dikirim. Coba lagi nanti.",
    );
    expect(screen.getByText("Pengiriman gagal")).toBeInTheDocument();
    expect(screen.queryByText("Jika akun terdaftar, email pemulihan telah dikirim.")).not.toBeInTheDocument();
  });
});
