import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/actions", () => ({
  requestPasswordReset: vi.fn(),
}));

import { ResetPasswordForm } from "@/components/auth/reset-password-form";

describe("ResetPasswordForm", () => {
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
});
