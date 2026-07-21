import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/actions", () => ({
  login: vi.fn(),
}));

import { LoginForm } from "@/components/auth/login-form";

describe("LoginForm", () => {
  it("reports invalid input with labelled fields and one primary submit", async () => {
    const user = userEvent.setup();
    render(<LoginForm />);

    const email = screen.getByLabelText("Email");
    const password = screen.getByLabelText("Password");
    const submit = screen.getByRole("button", { name: "Masuk" });

    await user.tab();
    expect(email).toHaveFocus();
    await user.tab();
    expect(password).toHaveFocus();
    await user.tab();
    expect(submit).toHaveFocus();

    await user.click(submit);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Email atau password tidak valid.",
    );
    expect(email).toHaveAttribute("aria-invalid", "true");
    expect(password).toHaveAttribute("aria-invalid", "true");
    expect(screen.getAllByRole("button")).toHaveLength(1);
    expect(submit).toBeEnabled();
  });
});
