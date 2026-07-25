import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GENERATION_MODEL } from "@/lib/ai/types";
import { AgentEditor } from "@/components/agents/agent-editor";
import type { AgentDraft, AgentLiveConfig } from "@/lib/agents/types";
import type { ManagementActionResult } from "@/lib/management/action-result";
import type { SkillCollectionItem } from "@/components/agents/skill-collection";
import { validDraft } from "../unit/agent-schema.test";

const { push } = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push }),
}));

const agentBase = "/workspace/test/agent/00000000-0000-4000-8000-000000000011";
const draft = () => structuredClone(validDraft);
const agent: AgentLiveConfig = {
  id: draft().id,
  institutionId: draft().institutionId,
  name: draft().name,
  description: draft().description,
  instructions: draft().instructions,
  fallbackMessage: draft().fallbackMessage,
  lockVersion: draft().lockVersion,
  scenarios: [],
};
const skills: SkillCollectionItem[] = [{
  id: "00000000-0000-4000-8000-000000000012",
  name: "Layanan PPID",
  description: "Menjawab pertanyaan layanan PPID.",
  publicationStatus: "unpublished",
  archivedAt: null,
  activePackageRevisionId: "00000000-0000-4000-8000-000000000101",
  lockVersion: 1,
  updatedAt: "2025-06-01T00:00:00.000Z",
}];

type SaveResult = ManagementActionResult<{ lockVersion: number }>;
type SaveHandler = (draft: AgentDraft, expectedLockVersion: number) => Promise<SaveResult>;

const defaultProps = {
  initialDraft: draft(),
  agent,
  skills,
  agentBase,
  onSave: vi.fn() as SaveHandler,
  onReload: vi.fn() as () => Promise<AgentDraft>,
  onReloadCollection: vi.fn() as () => Promise<unknown>,
  onPublish: vi.fn() as (skillId: string, lockVersion: number) => Promise<unknown>,
  onUnpublish: vi.fn() as (skillId: string, lockVersion: number) => Promise<unknown>,
  onArchive: vi.fn() as (skillId: string, lockVersion: number) => Promise<unknown>,
  onRestore: vi.fn() as (skillId: string, lockVersion: number) => Promise<unknown>,
  onHardDelete: vi.fn() as (skillId: string, lockVersion: number) => Promise<unknown>,
  onDuplicate: vi.fn() as (skillId: string, lockVersion: number) => Promise<unknown>,
};

describe("AgentEditor staged builder", () => {
  beforeEach(() => { push.mockReset(); });

  it("renders skill collection and identity section", async () => {
    const user = userEvent.setup();
    render(<AgentEditor {...defaultProps} />);
    await user.click(screen.getByRole("button", { name: "Skill" }));
    expect(screen.getByText("Layanan PPID")).toBeInTheDocument();
    expect(screen.getByText("Menjawab pertanyaan layanan PPID.")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Identitas" }));
    expect(screen.getByText(GENERATION_MODEL)).toBeInTheDocument();
  });

  it("announces dirty/saving/saved states and warns before leaving", async () => {
    const user = userEvent.setup();
    let resolveSave!: (value: SaveResult) => void;
    const onSave = vi.fn<SaveHandler>(() => new Promise((resolve) => { resolveSave = resolve; }));
    render(<AgentEditor {...defaultProps} onSave={onSave} />);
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
    render(<AgentEditor {...defaultProps} />);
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
    render(<AgentEditor {...defaultProps} onSave={onSave} onReload={vi.fn<() => Promise<AgentDraft>>().mockResolvedValue(latest)} />);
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
    render(<AgentEditor {...defaultProps} />);
    expect(screen.getByText(GENERATION_MODEL)).toBeInTheDocument();
    expect(screen.getByText("bge-m3 (1024 dimensi)")).toBeInTheDocument();
    expect(screen.queryByLabelText(/model.*terkunci/i)).not.toBeInTheDocument();
  });

  it("renders skill section with Tambah Skill link and skill list", async () => {
    const user = userEvent.setup();
    render(<AgentEditor {...defaultProps} />);
    await user.click(screen.getByRole("button", { name: "Skill" }));
    expect(screen.getByText("Layanan PPID")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Tambah Skill" })).toHaveAttribute("href", `${agentBase}/skills/new`);
  });

  it("renders exactly three sections: Identitas, Skill, Skenario", () => {
    render(<AgentEditor {...defaultProps} />);
    expect(screen.getByRole("button", { name: "Identitas" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Skill" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Skenario" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Sumber pengetahuan" })).not.toBeInTheDocument();
  });

  it("saves live config by calling onSave with identity and scenarios", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn<SaveHandler>().mockResolvedValue({ status: "success", message: "Tersimpan.", data: { lockVersion: 4 } });
    render(<AgentEditor {...defaultProps} onSave={onSave} />);
    await user.click(screen.getByRole("button", { name: "Identitas" }));
    await user.clear(screen.getByLabelText("Nama agent"));
    await user.type(screen.getByLabelText("Nama agent"), "Asisten Live");
    await user.click(screen.getByRole("button", { name: "Simpan draft" }));
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    const [savedDraft] = onSave.mock.calls[0];
    expect(savedDraft.name).toBe("Asisten Live");
    expect(savedDraft.description).toBe(draft().description);
    expect(savedDraft.instructions).toBe(draft().instructions);
    expect(savedDraft.fallbackMessage).toBe(draft().fallbackMessage);
    expect(savedDraft.scenarios).toEqual(draft().scenarios);
    expect(onSave.mock.calls[0][1]).toBe(draft().lockVersion);
  });
});
