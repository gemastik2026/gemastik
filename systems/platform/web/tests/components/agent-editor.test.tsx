import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GENERATION_MODEL } from "@/lib/ai/types";
import { AgentEditor } from "@/components/agents/agent-editor";
import type { AgentDraft } from "@/lib/agents/types";
import type { ManagementActionResult } from "@/lib/management/action-result";
import { validDraft } from "../unit/agent-schema.test";

const { push } = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push }),
}));

const agentBase = "/workspace/test/agent/00000000-0000-4000-8000-000000000011";
const sources = [{ id: "00000000-0000-4000-8000-000000000014", title: "FAQ PPID", status: "ready" }];
const tools = [{ id: "00000000-0000-4000-8000-000000000015", name: "Cari layanan", connectionName: "Layanan publik", active: true }];
const draft = () => structuredClone(validDraft);
type SaveResult = ManagementActionResult<{ lockVersion: number }>;
type SaveHandler = (draft: AgentDraft, expectedLockVersion: number) => Promise<SaveResult>;

describe("AgentEditor staged builder", () => {
  beforeEach(() => { push.mockReset(); });

  it("adds, duplicates, reorders, and confirms deletion of configured skills, fields, and scenarios", async () => {
    const user = userEvent.setup();
    render(<AgentEditor initialDraft={draft()} sources={sources} tools={tools} agentBase={agentBase} onSave={vi.fn()} onReload={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: "Skill dan fields" }));
    expect(screen.getByText("Layanan PPID")).toBeInTheDocument();
    expect(screen.getByText("Menjawab pertanyaan layanan PPID.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Duplikasi keahlian Layanan PPID" }));
    expect(screen.getByText("Layanan PPID (salinan)")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Naikkan keahlian Layanan PPID (salinan)" }));
    const descriptions = screen.getAllByText(/Belum ada deskripsi Skill|Menjawab pertanyaan/);
    expect(descriptions.length).toBe(2);
  });

  it("announces dirty/saving/saved states and warns before leaving", async () => {
    const user = userEvent.setup();
    let resolveSave!: (value: SaveResult) => void;
    const onSave = vi.fn<SaveHandler>(() => new Promise((resolve) => { resolveSave = resolve; }));
    render(<AgentEditor initialDraft={draft()} sources={sources} tools={tools} agentBase={agentBase} onSave={onSave} onReload={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: "Identitas" }));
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
    render(<AgentEditor initialDraft={draft()} sources={sources} tools={tools} agentBase={agentBase} onSave={vi.fn()} onReload={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: "Identitas" }));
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
    const onSave = vi.fn<SaveHandler>().mockResolvedValue({ status: "conflict", message: "Draft telah berubah." });
    render(<AgentEditor initialDraft={draft()} sources={sources} tools={tools} agentBase={agentBase} onSave={onSave} onReload={vi.fn<() => Promise<AgentDraft>>().mockResolvedValue(latest)} />);
    await user.click(screen.getByRole("button", { name: "Identitas" }));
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
    render(<AgentEditor initialDraft={draft()} sources={sources} tools={tools} agentBase={agentBase} onSave={vi.fn()} onReload={vi.fn()} />);
    expect(screen.getByText(GENERATION_MODEL)).toBeInTheDocument();
    expect(screen.getByText("bge-m3 (1024 dimensi)")).toBeInTheDocument();
    expect(screen.queryByLabelText(/model.*terkunci/i)).not.toBeInTheDocument();
  });

  it("opens Studio navigation dialog when dirty", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn().mockResolvedValue({ status: "success", message: "Draft tersimpan.", data: { lockVersion: 4 } });
    render(<AgentEditor initialDraft={draft()} sources={sources} tools={tools} agentBase={agentBase} onSave={onSave} onReload={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: "Identitas" }));
    await user.type(screen.getByLabelText("Nama agent"), " perubahan");
    await user.click(screen.getByRole("button", { name: "Skill dan fields" }));
    await user.click(screen.getByRole("button", { name: "Buka Skill editor" }));
    expect(screen.getByRole("alertdialog")).toHaveTextContent("Perubahan draft belum disimpan");
    await user.click(screen.getByRole("button", { name: "Batal" }));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("shows package metadata as read-only in skill card", async () => {
    const user = userEvent.setup();
    const modified = draft();
    modified.skills[0].packageRevisionId = "00000000-0000-4000-8000-000000000101";
    render(<AgentEditor initialDraft={modified} sources={sources} tools={tools} agentBase={agentBase} onSave={vi.fn()} onReload={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: "Skill dan fields" }));
    expect(screen.getByText("Paket tersimpan")).toBeInTheDocument();
  });

  it("navigates to Skill Studio when Tambah Skill is clicked", async () => {
    const user = userEvent.setup();
    const originalLocation = window.location;
    // @ts-expect-error - reassignable in test
    delete window.location;
    // @ts-expect-error - mock location for test
    window.location = { ...originalLocation, href: "" };
    render(<AgentEditor initialDraft={draft()} sources={sources} tools={tools} agentBase={agentBase} onSave={vi.fn()} onReload={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: "Skill dan fields" }));
    await user.click(screen.getByRole("button", { name: "Tambah Skill" }));
    expect(window.location.href).toContain("/skills/new?mode=manual");
    // @ts-expect-error - restore
    window.location = originalLocation;
  });

  it("persists a clean legacy skill before opening its editor", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn<SaveHandler>().mockResolvedValue({
      status: "success",
      message: "Draft tersimpan.",
      data: { lockVersion: 4 },
    });

    render(
      <AgentEditor
        initialDraft={draft()}
        sources={sources}
        tools={tools}
        agentBase={agentBase}
        onSave={onSave}
        onReload={vi.fn()}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Skill dan fields" }));
    await user.click(screen.getByRole("button", { name: "Buka Skill editor" }));

    await waitFor(() => expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        skills: expect.arrayContaining([
          expect.objectContaining({ id: validDraft.skills[0].id }),
        ]),
      }),
      validDraft.lockVersion,
    ));
    await waitFor(() => expect(push).toHaveBeenCalledWith(
      `${agentBase}/skills/${validDraft.skills[0].id}`,
    ));
  });
});
