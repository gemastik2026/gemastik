import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/app/(management)/platform/actions", () => ({
  createInstitution: vi.fn().mockResolvedValue({ ok: true }),
}));

import { InstitutionForm } from "@/components/institutions/institution-form";

describe("InstitutionForm", () => {
  it("requires labelled fields and reports an accessible client-side validation error", async () => {
    const user = userEvent.setup();
    render(<InstitutionForm />);

    expect(screen.getByLabelText("Nama instansi")).toBeRequired();
    expect(screen.getByLabelText("Slug")).toHaveAttribute("pattern", "[a-z0-9]+(?:-[a-z0-9]+)*");
    await user.tab();
    expect(screen.getByLabelText("Nama instansi")).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Buat instansi" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Nama instansi wajib diisi");
  });
});
