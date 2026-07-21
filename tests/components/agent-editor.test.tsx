import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { AgentEditor } from "@/components/agents/agent-editor";
import { validDraft } from "../unit/agent-schema.test";

const sources = [{ id: "00000000-0000-4000-8000-000000000014", title: "FAQ PPID", status: "ready" }];
const tools = [{ id: "00000000-0000-4000-8000-000000000015", name: "Cari layanan", connectionName: "Layanan publik", active: true }];
const freshDraft = () => structuredClone(validDraft);

describe("AgentEditor", () => {
  it("shows locked model names and has no model selector", () => {
    render(<AgentEditor initialDraft={validDraft} sources={sources} tools={tools} onSave={vi.fn()} />);

    expect(screen.getByText("qwen3:14b")).toBeInTheDocument();
    expect(screen.getByText("nomic-embed-text")).toBeInTheDocument();
    expect(screen.queryAllByRole("combobox")).toHaveLength(0);
  });

  it("adds a skill and field with keyboard controls", async () => {
    const user = userEvent.setup();
    render(<AgentEditor initialDraft={validDraft} sources={sources} tools={tools} onSave={vi.fn()} />);

    await user.tab();
    await user.keyboard("{Enter}");
    await user.click(screen.getByRole("tab", { name: "Keahlian" }));
    await user.click(screen.getByRole("button", { name: "Tambah keahlian" }));
    await user.click(screen.getAllByRole("button", { name: "Tambah field" }).at(-1)!);

    expect(screen.getAllByLabelText("Nama keahlian")).toHaveLength(2);
    expect(screen.getAllByLabelText("Kunci field")).toHaveLength(2);
  });

  it("marks invalid field controls accessibly", async () => {
    const user = userEvent.setup();
    render(<AgentEditor initialDraft={validDraft} sources={sources} tools={tools} onSave={vi.fn()} />);

    await user.clear(screen.getByLabelText("Nama agent"));
    await user.click(screen.getByRole("button", { name: "Simpan draft" }));

    const name = await screen.findByLabelText("Nama agent");
    expect(name).toHaveAttribute("aria-invalid", "true");
    expect(name.closest("[data-slot='field']")).toHaveAttribute("data-invalid");
  });

  it("prevents a mutation mapping without confirmation", async () => {
    const user = userEvent.setup();
    render(<AgentEditor initialDraft={validDraft} sources={sources} tools={tools} onSave={vi.fn()} />);

    await user.click(screen.getByRole("tab", { name: "Keahlian" }));
    await user.click(screen.getByRole("checkbox", { name: "Tool ini melakukan perubahan" }));
    expect(screen.getByText("Tool yang melakukan perubahan wajib memerlukan konfirmasi.")).toBeInTheDocument();
  });

  it("shows a conflict without clearing entered values", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn().mockResolvedValue({ code: "EDIT_CONFLICT", message: "Draft telah berubah. Muat ulang sebelum menyimpan." });
    render(<AgentEditor initialDraft={freshDraft()} sources={sources} tools={tools} onSave={onSave} />);

    await user.clear(screen.getByLabelText("Nama agent"));
    await user.type(screen.getByLabelText("Nama agent"), "Draf lokal saya");
    await user.click(screen.getByRole("button", { name: "Simpan draft" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Draft telah berubah");
    expect(screen.getByLabelText("Nama agent")).toHaveValue("Draf lokal saya");
    expect(screen.getByRole("button", { name: "Muat ulang draft" })).toBeInTheDocument();
  });

  it("has exactly one primary save action", () => {
    render(<AgentEditor initialDraft={validDraft} sources={sources} tools={tools} onSave={vi.fn()} />);
    expect(screen.getAllByRole("button", { name: "Simpan draft" })).toHaveLength(1);
  });

  it("edits structured skill, scope, tool, and scenario controls before saving the complete draft", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn().mockResolvedValue({ lockVersion: 4 });
    render(<AgentEditor initialDraft={validDraft} sources={sources} tools={tools} onSave={onSave} />);

    await user.click(screen.getByRole("tab", { name: "Keahlian" }));
    fireEvent.change(screen.getByLabelText("Label field"), { target: { value: "Nama pemohon" } });
    fireEvent.change(screen.getByLabelText("Urutan field"), { target: { value: "4" } });
    await user.click(screen.getByRole("checkbox", { name: "Field wajib diisi" }));
    fireEvent.change(screen.getByLabelText("Panjang minimum"), { target: { value: "3" } });
    fireEvent.change(screen.getByLabelText("Panjang maksimum"), { target: { value: "140" } });
    fireEvent.change(screen.getByLabelText("Pola validasi"), { target: { value: "^abc+$" } });
    await user.click(screen.getByRole("checkbox", { name: "Sumber wajib tersedia: FAQ PPID" }));
    await user.click(screen.getByRole("checkbox", { name: "Tool wajib tersedia" }));

    await user.click(screen.getByRole("tab", { name: "Skenario" }));
    await user.click(screen.getByRole("checkbox", { name: "Skenario wajib lulus" }));
    await user.click(screen.getByRole("checkbox", { name: "Sitasi wajib ada" }));
    fireEvent.change(screen.getByLabelText("Keahlian yang diharapkan"), { target: { value: validDraft.skills[0].id } });
    fireEvent.change(screen.getByLabelText("Tool yang diizinkan"), { target: { value: validDraft.skills[0].tools[0].toolId } });
    fireEvent.change(screen.getByLabelText("Tool yang ditolak"), { target: { value: "00000000-0000-4000-8000-000000000017" } });

    await user.click(screen.getByRole("button", { name: "Simpan draft" }));

    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
      skills: [expect.objectContaining({
        fields: [expect.objectContaining({
          label: "Nama pemohon",
          required: false,
          sortOrder: 4,
          validation: { minLength: 3, maxLength: 140, pattern: "^abc+$" },
        })],
        knowledge: [{ sourceId: sources[0].id, required: false }],
        tools: [{ toolId: tools[0].id, required: true, mutation: false, requiresConfirmation: false }],
      })],
      scenarios: [expect.objectContaining({
        required: false,
        assertions: expect.objectContaining({
          citationRequired: false,
          expectedSkillId: validDraft.skills[0].id,
          allowedToolIds: [tools[0].id],
          deniedToolIds: ["00000000-0000-4000-8000-000000000017"],
        }),
      })],
    }), 3);
  });

  it("saves select-field options through the typed field control", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn().mockResolvedValue({ lockVersion: 4 });
    render(<AgentEditor initialDraft={freshDraft()} sources={sources} tools={tools} onSave={onSave} />);

    await user.click(screen.getByRole("tab", { name: "Keahlian" }));
    await user.click(screen.getByRole("combobox", { name: "Tipe field" }));
    await screen.findByRole("option", { name: "select" });
    await user.keyboard("{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}{Enter}");
    fireEvent.change(screen.getByLabelText("Pilihan field"), { target: { value: "Permohonan, Keberatan" } });
    await user.click(screen.getByRole("button", { name: "Simpan draft" }));

    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
      skills: [expect.objectContaining({
        fields: [expect.objectContaining({
          fieldType: "select",
          validation: expect.objectContaining({ options: ["Permohonan", "Keberatan"] }),
        })],
      })],
    }), 3);
  });
});
