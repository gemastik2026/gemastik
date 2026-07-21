import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/app/(management)/platform/actions", () => ({
  createInstitution: vi.fn().mockResolvedValue({ ok: true }),
  inviteInstitutionAdmin: vi.fn().mockResolvedValue({ ok: true }),
}));

import { InstitutionForm } from "@/components/institutions/institution-form";
import { InvitationForm } from "@/components/institutions/invitation-form";
import { StatusBadge } from "@/components/admin/status-badge";
import { inviteInstitutionAdmin } from "@/app/(management)/platform/actions";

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

describe("InvitationForm", () => {
  it("normalizes email submissions and never renders an invitation token", async () => {
    const user = userEvent.setup();
    render(<InvitationForm institutionId="00000000-0000-4000-8000-000000000010" institutionName="PPID Bojonegoro" />);

    await user.type(screen.getByLabelText("Email admin instansi"), "ADMIN@PPID.GO.ID");
    await user.click(screen.getByRole("button", { name: "Kirim undangan" }));

    await vi.waitFor(() => expect(inviteInstitutionAdmin).toHaveBeenCalled());
    const submitted = vi.mocked(inviteInstitutionAdmin).mock.calls[0][0] as FormData;
    expect(submitted.get("email")).toBe("admin@ppid.go.id");
    expect(screen.queryByText(/token/i)).not.toBeInTheDocument();
  });
});

describe("invitation status", () => {
  it("renders a visible label for revoked invitations", () => {
    render(<StatusBadge status={"revoked" as never} />);
    expect(screen.getByText("Dicabut")).toBeInTheDocument();
  });
});
