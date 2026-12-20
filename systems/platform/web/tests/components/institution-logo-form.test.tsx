import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

type ActionResult = { ok: true } | { ok: false; error: string };

const { updateInstitutionLogo } = vi.hoisted(() => ({
  updateInstitutionLogo: vi.fn<(formData: FormData) => Promise<ActionResult>>(),
}));

vi.mock("@/app/(management)/platform/actions", () => ({ updateInstitutionLogo }));

import { InstitutionLogoForm } from "@/components/institutions/institution-logo-form";

describe("InstitutionLogoForm", () => {
  it("submits the selected logo for the intended institution", async () => {
    const user = userEvent.setup();
    updateInstitutionLogo.mockResolvedValueOnce({ ok: true });
    render(
      <InstitutionLogoForm
        institutionId="00000000-0000-4000-8000-000000000001"
        institutionName="PPID"
        logoUrl="https://cdn.example.go.id/ppid.png"
      />,
    );

    expect(screen.getByRole("img", { name: "Logo PPID" })).toHaveAttribute(
      "src",
      "https://cdn.example.go.id/ppid.png",
    );
    const input = screen.getByLabelText("Ganti logo");
    const file = new File(["logo"], "ppid.png", { type: "image/png" });
    await user.upload(input, file);
    await user.click(screen.getByRole("button", { name: "Simpan logo" }));

    expect(updateInstitutionLogo).toHaveBeenCalledOnce();
    const data = requiredValue(updateInstitutionLogo.mock.calls[0])[0];
    expect(data.get("institutionId")).toBe("00000000-0000-4000-8000-000000000001");
    expect(data.has("logo")).toBe(true);
  });

  it("renders runtime logo URLs directly without Next image optimization", () => {
    const logoUrl = "/api/institution-logos?path=ppid%2Flogo.png";
    render(
      <InstitutionLogoForm
        institutionId="00000000-0000-4000-8000-000000000001"
        institutionName="PPID"
        logoUrl={logoUrl}
      />,
    );

    const image = screen.getByRole("img", { name: "Logo PPID" });
    expect(image).toHaveAttribute("src", logoUrl);
    expect(image).not.toHaveAttribute("srcset");
  });
});

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}
