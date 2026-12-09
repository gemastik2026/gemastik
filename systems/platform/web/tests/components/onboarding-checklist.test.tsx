import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { OnboardingChecklist } from "@/components/admin/onboarding-checklist";

describe("OnboardingChecklist", () => {
  it("renders visible completion text and section links", () => {
    render(
      <OnboardingChecklist
        institutionSlug="ppid"
        items={[
          { label: "Skills", complete: true, href: "/skills" },
          { label: "Knowledge siap", complete: false, href: "/knowledge" },
        ]}
      />,
    );
    expect(screen.getByText("Selesai — Skills")).toBeInTheDocument();
    expect(screen.getByText("Belum selesai — Knowledge siap")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Skills/ })).toHaveAttribute(
      "href",
      "/workspace/ppid/skills",
    );
    expect(screen.getByRole("status")).toHaveTextContent("1 dari 2 selesai");
  });
});
