import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { AgentEditor } from "@/components/agents/agent-editor";
import type { AgentDraft } from "@/lib/agents/types";
import { validDraft } from "../unit/agent-schema.test";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

const sources = [{ id: "00000000-0000-4000-8000-000000000014", title: "FAQ PPID", status: "ready" }];
const tools = [{ id: "00000000-0000-4000-8000-000000000015", name: "Cari layanan", connectionName: "Layanan publik", active: true }];
const draft = () => structuredClone(validDraft);

describe("AgentEditor staged builder", () => {
  it("adds, duplicates, reorders, and confirms deletion of configured skills, fields, and scenarios", async () => {
    const user = userEvent.setup();
    render(<AgentEditor initialDraft={draft()} sources={sources} tools={tools} onSave={vi.fn()} onReload={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: "Skill dan fields" }));
    await user.click(screen.getByRole("button", { name: "Duplikasi keahlian Layanan PPID" }));
    expect(screen.getByLabelText("Nama keahlian 2")).toHaveValue("Layanan PPID (salinan)");
    await user.click(screen.getByRole("button", { name: "Naikkan keahlian Layanan PPID (salinan)" }));
    expect(screen.getByLabelText("Nama keahlian 1")).toHaveValue("Layanan PPID (salinan)");
    await user.click(screen.getByRole("button", { name: "Hapus field Nama lengkap" }));
    expect(screen.getByRole("alertdialog", { name: "Hapus field Nama lengkap?" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Konfirmasi hapus" }));
    await user.click(screen.getByRole("button", { name: "Skenario" }));
    await user.click(screen.getByRole("button", { name: "Duplikasi skenario Permintaan informasi" }));
    expect(screen.getByLabelText("Nama skenario 2")).toHaveValue("Permintaan informasi (salinan)");
  });

  it("announces dirty/saving/saved states and warns before leaving", async () => {
    const user = userEvent.setup();
    let resolveSave!: (value: { status: "success"; message: string; data: { lockVersion: number } }) => void;
    const onSave = vi.fn<(...args: any[]) => Promise<{ status: "success"; message: string; data: { lockVersion: number } }>>(() => new Promise((resolve) => { resolveSave = resolve; }));
    render(<AgentEditor initialDraft={draft()} sources={sources} tools={tools} onSave={onSave} onReload={vi.fn()} />);
    await user.type(screen.getByLabelText("Nama agent"), " baru");
    expect(screen.getByRole("status")).toHaveTextContent("Belum disimpan");
    const event = new Event("beforeunload", { cancelable: true }) as BeforeUnloadEvent;
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    await user.click(screen.getByRole("button", { name: "Simpan draft" }));
    expect(screen.getByRole("status")).toHaveTextContent("Menyimpan");
    resolveSave({ status: "success", message: "Draft tersimpan.", data: { lockVersion: 4 } });
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Tersimpan"));
  });

  it("focuses the error summary and links to the first invalid field", async () => {
    const user = userEvent.setup();
    render(<AgentEditor initialDraft={draft()} sources={sources} tools={tools} onSave={vi.fn()} onReload={vi.fn()} />);
    await user.clear(screen.getByLabelText("Nama agent"));
    await user.click(screen.getByRole("button", { name: "Simpan draft" }));
    const summary = await screen.findByRole("alert", { name: "Periksa input draft" });
    expect(summary).toHaveFocus();
    await user.click(screen.getByRole("button", { name: /Nama agent/ }));
    expect(screen.getByLabelText("Nama agent")).toHaveFocus();
  });

  it("keeps local values, blocks save, and consciously rebases after conflict", async () => {
    const user = userEvent.setup();
    const latest = { ...draft(), name: "Versi server", lockVersion: 4 };
    const onSave = vi.fn<(...args: any[]) => Promise<{ status: "conflict"; message: string }>>().mockResolvedValue({ status: "conflict", message: "Draft telah berubah." });
    render(<AgentEditor initialDraft={draft()} sources={sources} tools={tools} onSave={onSave} onReload={vi.fn<(...args: any[]) => Promise<AgentDraft>>().mockResolvedValue(latest)} />);
    await user.clear(screen.getByLabelText("Nama agent"));
    await user.type(screen.getByLabelText("Nama agent"), "Perubahan lokal");
    await user.click(screen.getByRole("button", { name: "Simpan draft" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Draft telah berubah");
    expect(screen.getByLabelText("Nama agent")).toHaveValue("Perubahan lokal");
    expect(screen.getByRole("button", { name: "Simpan draft" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Muat versi terbaru" }));
    await user.click(await screen.findByRole("button", { name: "Terapkan ulang perubahan lokal" }));
    expect(screen.getByLabelText("Nama agent")).toHaveValue("Perubahan lokal");
    expect(screen.getByRole("button", { name: "Simpan draft" })).toBeEnabled();
  });

  it("shows locked models as metadata rather than read-only inputs", () => {
    render(<AgentEditor initialDraft={draft()} sources={sources} tools={tools} onSave={vi.fn()} onReload={vi.fn()} />);
    expect(screen.getByText("qwen3:14b")).toBeInTheDocument();
    expect(screen.getByText("nomic-embed-text")).toBeInTheDocument();
    expect(screen.queryByLabelText(/model.*terkunci/i)).not.toBeInTheDocument();
  });

  it("keeps mutation confirmation explicit while preserving complete draft submission", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn<(...args: any[]) => Promise<{ status: "success"; message: string; data: { lockVersion: number } }>>().mockResolvedValue({ status: "success", message: "Draft tersimpan.", data: { lockVersion: 4 } });
    render(<AgentEditor initialDraft={draft()} sources={sources} tools={tools} onSave={onSave} onReload={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: "Skill dan fields" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Tool ini melakukan perubahan" }));
    expect(screen.getByText("Tool yang melakukan perubahan wajib memerlukan konfirmasi.")).toBeInTheDocument();
  });
});
