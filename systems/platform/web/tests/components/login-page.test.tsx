import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/components/auth/login-form", () => ({
  LoginForm: () => <form aria-label="Form masuk" />,
}));

import LoginPage from "@/app/(auth)/login/page";

describe("LoginPage", () => {
  it("renders the ordinary login form for a legacy invitation link", async () => {
    render(
      await LoginPage({
        searchParams: Promise.resolve({ invitation: "legacy-invitation-token" }),
      }),
    );

    expect(screen.getByLabelText("Form masuk")).toBeInTheDocument();
    expect(screen.queryByText("Lupa password?")).not.toBeInTheDocument();
  });

  it("explains that an account cannot access a protected page", async () => {
    render(
      await LoginPage({
        searchParams: Promise.resolve({ error: "forbidden" }),
      }),
    );

    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("Akses ditolak");
    expect(alert).toHaveTextContent(
      "Akun ini tidak memiliki akses ke halaman tersebut.",
    );
  });
});
