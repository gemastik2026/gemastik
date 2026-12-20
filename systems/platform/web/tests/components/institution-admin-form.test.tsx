import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

type ActionResult = { ok: true } | { ok: false; error: string };

const { createInstitutionAdmin } = vi.hoisted(() => ({
  createInstitutionAdmin: vi.fn<(formData: FormData) => Promise<ActionResult>>(),
}));

vi.mock("@/app/(management)/platform/actions", () => ({ createInstitutionAdmin }));

import { InstitutionAdminForm } from "@/components/institutions/institution-admin-form";

const institutionId = "00000000-0000-4000-8000-000000000001";

async function openForm() {
  const user = userEvent.setup();
  render(<InstitutionAdminForm institutionId={institutionId} institutionName="Dinas Kominfo" />);
  await user.click(screen.getByRole("button", { name: "Tambah admin instansi" }));
  return user;
}

describe("InstitutionAdminForm", () => {
  beforeEach(() => {
    createInstitutionAdmin.mockReset();
  });

  it("shows the institution name and submits a new admin account", async () => {
    createInstitutionAdmin.mockResolvedValueOnce({ ok: true });
    const user = await openForm();

    expect(screen.getByText("Dinas Kominfo")).toBeInTheDocument();
    await user.type(screen.getByLabelText("Nama"), "Siti Rahma");
    await user.type(screen.getByLabelText("Email"), "siti.rahma@example.go.id");
    await user.type(screen.getByLabelText("Kata sandi"), "rahasia-kuat");
    await user.click(screen.getByRole("button", { name: "Tambah admin" }));

    expect(createInstitutionAdmin).toHaveBeenCalledOnce();
    const data = requiredValue(createInstitutionAdmin.mock.calls[0])[0];
    expect(data.get("institutionId")).toBe(institutionId);
    expect(data.get("displayName")).toBe("Siti Rahma");
    expect(data.get("email")).toBe("siti.rahma@example.go.id");
    expect(data.get("password")).toBe("rahasia-kuat");
  });

  it("keeps the entered credentials when the email is already registered", async () => {
    createInstitutionAdmin.mockResolvedValueOnce({ ok: false, error: "Email sudah terdaftar" });
    const user = await openForm();

    await user.type(screen.getByLabelText("Nama"), "Siti Rahma");
    await user.type(screen.getByLabelText("Email"), "siti.rahma@example.go.id");
    await user.type(screen.getByLabelText("Kata sandi"), "rahasia-kuat");
    await user.click(screen.getByRole("button", { name: "Tambah admin" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Email sudah terdaftar");
    expect(screen.getByLabelText("Nama")).toHaveValue("Siti Rahma");
    expect(screen.getByLabelText("Email")).toHaveValue("siti.rahma@example.go.id");
    expect(screen.getByLabelText("Kata sandi")).toHaveValue("rahasia-kuat");
  });

  it("validates the password length before calling the server action", async () => {
    const user = await openForm();

    await user.type(screen.getByLabelText("Nama"), "Siti Rahma");
    await user.type(screen.getByLabelText("Email"), "siti.rahma@example.go.id");
    await user.type(screen.getByLabelText("Kata sandi"), "pendek");
    await user.click(screen.getByRole("button", { name: "Tambah admin" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Kata sandi harus 8–200 karakter.");
    expect(createInstitutionAdmin).not.toHaveBeenCalled();
  });
});

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}
