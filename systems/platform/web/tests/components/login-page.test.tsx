import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/components/auth/login-form", () => ({
  LoginForm: () => <form aria-label="Form masuk" />,
}));

import LoginPage from "@/app/(auth)/login/page";

describe("LoginPage", () => {
  it("explains that an invalid auth link must be replaced", async () => {
    render(
      await LoginPage({
        searchParams: Promise.resolve({ error: "invalid-link" }),
      }),
    );

    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("Tautan tidak valid");
    expect(alert).toHaveTextContent(
      "Tautan undangan atau pemulihan tidak valid atau sudah kedaluwarsa. Minta tautan baru.",
    );
  });
});
