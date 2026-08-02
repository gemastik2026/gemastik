import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { PpidSkillDemo } from "@/components/agents/ppid-skill-demo";

describe("PpidSkillDemo", () => {
  it("menampilkan koleksi Skill PPID dan memfilter status", async () => {
    const user = userEvent.setup();
    render(<PpidSkillDemo />);

    expect(screen.getByText("Permohonan Informasi Publik")).toBeInTheDocument();
    expect(screen.getByText("Pelacakan Status Permohonan")).toBeInTheDocument();
    expect(screen.getByText("Pengajuan Keberatan")).toBeInTheDocument();
    expect(screen.getByText("Pencarian Informasi Publik")).toBeInTheDocument();
    expect(screen.getByText("Statistik Layanan PPID")).toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: /Draf/ }));

    expect(screen.getByText("Pencarian Informasi Publik")).toBeInTheDocument();
    expect(screen.queryByText("Pelacakan Status Permohonan")).not.toBeInTheDocument();
    expect(screen.queryByText("Statistik Layanan PPID")).not.toBeInTheDocument();
  });

  it("membuka Skill Studio dan menyunting paket file", async () => {
    const user = userEvent.setup();
    render(<PpidSkillDemo />);

    await user.click(screen.getByRole("button", { name: "Permohonan Informasi Publik" }));

    expect(screen.getByRole("heading", { name: "Skill Studio" })).toBeInTheDocument();
    expect((screen.getByLabelText("Edit SKILL.md") as HTMLTextAreaElement).value)
      .toContain("# Permohonan Informasi Publik");
    expect(screen.getAllByText("Referensi MCP").length).toBeGreaterThan(0);
    expect(screen.getAllByText("PPID Adapter").length).toBeGreaterThan(0);

    await user.click(screen.getByText("references/data-dan-tool.md"));
    expect((screen.getByLabelText("Edit references/data-dan-tool.md") as HTMLTextAreaElement).value)
      .toContain("ppid.create_information_request");

    await user.click(screen.getByText("references/alur-layanan.md"));
    expect((screen.getByLabelText("Edit references/alur-layanan.md") as HTMLTextAreaElement).value)
      .toContain("Registrasikan");
  });

  it("menambahkan Skill melalui alur Skill Studio sebelumnya", async () => {
    const user = userEvent.setup();
    render(<PpidSkillDemo />);

    await user.click(screen.getByRole("button", { name: "Tambah Skill" }));
    expect(screen.getByRole("heading", { name: "Tambah Skill" })).toBeInTheDocument();

    const editor = screen.getByLabelText("Edit SKILL.md");
    await user.clear(editor);
    await user.type(editor, `---
name: pelacakan-tiket-cepat
description: Membantu pelacakan tiket PPID.
---
# Pelacakan Tiket Cepat

Gunakan nomor tiket untuk mencari status permohonan.
`);
    await user.click(screen.getByRole("button", { name: "Simpan Skill" }));

    expect(await screen.findByText("Pelacakan Tiket Cepat berhasil disimpan.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Pelacakan Tiket Cepat" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Pelacakan Tiket Cepat" }));
    expect((screen.getByLabelText("Edit SKILL.md") as HTMLTextAreaElement).value)
      .toContain("Gunakan nomor tiket untuk mencari status permohonan.");
  });
});
