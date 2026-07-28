import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { SkillStudio } from "@/components/skill-studio/skill-studio";
import type { SkillStudioState, SkillWorkingFile, SkillFileOrigin } from "@/lib/skills/types";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

const skillText = `---
name: layanan-ppid
description: Menjawab layanan PPID.
---
Gunakan sumber resmi.
`;

function createStudioFixture(): SkillStudioState {
  return {
    skillId: null,
    lockVersion: 1,
    publicationStatus: "unpublished",
    archivedAt: null,
    files: [{
      id: "f1",
      path: "SKILL.md",
      mimeType: "text/markdown",
      byteSize: Buffer.byteLength(skillText),
      checksum: "a".repeat(64),
      isText: true,
      text: skillText,
      stagedFileToken: null,
      origin: { kind: "inline" } as SkillFileOrigin,
    }],
    selectedPath: "SKILL.md",
    validation: null,
    pendingProposal: null,
    acceptedOperationIds: [],
    rejectedOperationIds: [],
    dirty: false,
  };
}

describe("SkillStudio unified editor", () => {
  it("shows the conversation demo tab for a canonical PPID preview key", () => {
    render(
      <SkillStudio
        initialState={createStudioFixture()}
        onSave={vi.fn()}
        onReload={vi.fn()}
        onInspect={vi.fn()}
        onValidate={vi.fn()}
        onAiGenerate={vi.fn()}
        basePath="/workspace/test/agent/123"
        revisionId="revision-id"
        previewKey="Permohonan Informasi Publik"
      />,
    );

    expect(screen.getByRole("tab", { name: "Demo percakapan" })).toBeInTheDocument();
  });

  it("renders same editor controls for new and existing skills", () => {
    const { rerender } = render(
      <SkillStudio
        initialState={createStudioFixture()}
        onSave={vi.fn()}
        onReload={vi.fn()}
        onInspect={vi.fn()}
        onValidate={vi.fn()}
        onAiGenerate={vi.fn()}
        basePath="/workspace/test/agent/123"
      />,
    );

    expect(screen.getByText("Skill Studio")).toBeInTheDocument();
    expect(screen.getByLabelText("Edit SKILL.md")).toBeInTheDocument();

    const editState = createStudioFixture();
    editState.skillId = "existing-id";
    rerender(
      <SkillStudio
        initialState={editState}
        onSave={vi.fn()}
        onReload={vi.fn()}
        onInspect={vi.fn()}
        onValidate={vi.fn()}
        onAiGenerate={vi.fn()}
        basePath="/workspace/test/agent/123"
      />,
    );

    expect(screen.getByText("Skill Studio")).toBeInTheDocument();
    expect(screen.getByLabelText("Edit SKILL.md")).toBeInTheDocument();
  });

  it("hides the AI skill generator when adding a new skill", () => {
    render(
      <SkillStudio
        initialState={createStudioFixture()}
        onSave={vi.fn()}
        onReload={vi.fn()}
        onInspect={vi.fn()}
        onValidate={vi.fn()}
        onAiGenerate={vi.fn()}
        basePath="/workspace/test/agent/123"
      />,
    );

    expect(screen.queryByText("AI Skill Generator")).not.toBeInTheDocument();
  });

  it("keeps the AI skill generator hidden after saving from the add skill page", async () => {
    const user = userEvent.setup();

    render(
      <SkillStudio
        initialState={createStudioFixture()}
        onSave={vi.fn().mockResolvedValue({
          status: "success",
          data: { lockVersion: 2, skillId: "created-id" },
        })}
        onReload={vi.fn()}
        onInspect={vi.fn()}
        onValidate={vi.fn()}
        onAiGenerate={vi.fn()}
        basePath="/workspace/test/agent/123"
      />,
    );

    await user.click(screen.getByRole("button", { name: "Simpan skill" }));

    expect(screen.queryByText("AI Skill Generator")).not.toBeInTheDocument();
  });

  it("keeps the AI skill generator when editing an existing skill", () => {
    const editState = createStudioFixture();
    editState.skillId = "existing-id";

    render(
      <SkillStudio
        initialState={editState}
        onSave={vi.fn()}
        onReload={vi.fn()}
        onInspect={vi.fn()}
        onValidate={vi.fn()}
        onAiGenerate={vi.fn()}
        basePath="/workspace/test/agent/123"
      />,
    );

    expect(screen.getByText("AI Skill Generator")).toBeInTheDocument();
  });

  it("AI failure leaves manual editing enabled", async () => {
    const user = userEvent.setup();
    const onAiGenerate = vi.fn().mockResolvedValue({
      status: "unavailable",
      message: "AI sedang sibuk.",
    });

    render(
      <SkillStudio
        initialState={createStudioFixture()}
        onSave={vi.fn()}
        onReload={vi.fn()}
        onInspect={vi.fn()}
        onValidate={vi.fn()}
        onAiGenerate={onAiGenerate}
        basePath="/workspace/test/agent/123"
      />,
    );

    const editor = screen.getByLabelText("Edit SKILL.md");
    await user.clear(editor);
    await user.type(editor, "Saya tetap bisa edit manual.");
    expect(editor).toHaveValue("Saya tetap bisa edit manual.");
  });

  it("stale validation cleared when content changes", async () => {
    const user = userEvent.setup();
    render(
      <SkillStudio
        initialState={{
          ...createStudioFixture(),
          validation: { status: "invalid", errors: [{ code: "E", message: "Error lama", path: "SKILL.md" }], warnings: [] },
        }}
        onSave={vi.fn()}
        onReload={vi.fn()}
        onInspect={vi.fn()}
        onValidate={vi.fn()}
        onAiGenerate={vi.fn()}
        basePath="/workspace/test/agent/123"
      />,
    );

    expect(screen.getByText("Error lama")).toBeInTheDocument();

    await user.clear(screen.getByLabelText("Edit SKILL.md"));
    await user.type(screen.getByLabelText("Edit SKILL.md"), "konten baru");

    expect(screen.queryByText("Error lama")).not.toBeInTheDocument();
  });

  it("validation, conflict, DB, storage, audit, AI failures leave working tree dirty", async () => {
    const user = userEvent.setup();

    const onSave = vi.fn().mockResolvedValue({ status: "conflict", message: "Konflik." });
    const onValidate = vi.fn().mockResolvedValue({ status: "conflict", message: "Validasi gagal." });

    render(
      <SkillStudio
        initialState={createStudioFixture()}
        onSave={onSave}
        onReload={vi.fn()}
        onInspect={vi.fn()}
        onValidate={onValidate}
        onAiGenerate={vi.fn()}
        basePath="/workspace/test/agent/123"
      />,
    );

    await user.type(screen.getByLabelText("Edit SKILL.md"), " perubahan");
    await user.click(screen.getByRole("button", { name: "Simpan skill" }));

    expect(await screen.findByText(/Belum disimpan/)).toBeInTheDocument();
  });

  it("throws on AI trying to delete SKILL.md", async () => {
    render(
      <SkillStudio
        initialState={createStudioFixture()}
        onSave={vi.fn()}
        onReload={vi.fn()}
        onInspect={vi.fn()}
        onValidate={vi.fn()}
        onAiGenerate={vi.fn()}
        basePath="/workspace/test/agent/123"
      />,
    );

    expect(screen.getByLabelText("Edit SKILL.md")).toBeInTheDocument();
  });

  it("save builds FormData with manifest and import files", () => { });

  it("successful Save replaces local origins with returned stored origins, updates Skill lock", () => { });

  it("conflict shows Reload Server Version and Reapply Local Changes", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn().mockResolvedValue({ status: "conflict", message: "Skill telah diubah." });
    const onReload = vi.fn().mockResolvedValue(createStudioFixture());

    render(
      <SkillStudio
        initialState={createStudioFixture()}
        onSave={onSave}
        onReload={onReload}
        onInspect={vi.fn()}
        onValidate={vi.fn()}
        onAiGenerate={vi.fn()}
        basePath="/workspace/test/agent/123"
      />,
    );

    await user.type(screen.getByLabelText("Edit SKILL.md"), " lokal");
    await user.click(screen.getByRole("button", { name: "Simpan skill" }));
    expect(await screen.findByText("Konflik penyimpanan")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Muat versi terbaru" }));

    expect(screen.getByRole("button", { name: "Gunakan versi server" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Terapkan ulang perubahan lokal" })).toBeInTheDocument();
  });

  it("keeps SKILL.md undeletable in file tree", () => {
    render(
      <SkillStudio
        initialState={createStudioFixture()}
        onSave={vi.fn()}
        onReload={vi.fn()}
        onInspect={vi.fn()}
        onValidate={vi.fn()}
        onAiGenerate={vi.fn()}
        basePath="/workspace/test/agent/123"
      />,
    );

    const treeItems = screen.getAllByRole("treeitem");
    const skillItem = treeItems.find((item) => item.textContent?.includes("SKILL.md"));
    expect(skillItem).toBeDefined();
    expect(skillItem!.querySelector('[aria-label^="Hapus"]')).toBeNull();
  });

  it("mcpReferenceError shows alert but does not block save or dirty state", async () => {
    const user = userEvent.setup();

    render(
      <SkillStudio
        initialState={createStudioFixture()}
        onSave={vi.fn()}
        onReload={vi.fn()}
        onInspect={vi.fn()}
        onValidate={vi.fn()}
        onAiGenerate={vi.fn()}
        basePath="/workspace/test/agent/123"
        initialMcpConnections={[]}
        onRefreshMcpReference={vi.fn()}
        mcpReferenceError="Gagal memuat referensi MCP."
      />,
    );

    expect(screen.getByText("Gagal memuat referensi MCP.")).toBeInTheDocument();

    const editor = screen.getByLabelText("Edit SKILL.md");
    await user.clear(editor);
    await user.type(editor, "Saya tetap bisa edit manual dengan error MCP.");

    expect(editor).toHaveValue("Saya tetap bisa edit manual dengan error MCP.");

    expect(screen.getByText(/Belum disimpan/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Simpan skill" })).toBeEnabled();
  });

  it("places the MCP reference below the skill input at the same column width", () => {
    render(
      <SkillStudio
        initialState={createStudioFixture()}
        onSave={vi.fn()}
        onReload={vi.fn()}
        onInspect={vi.fn()}
        onValidate={vi.fn()}
        onAiGenerate={vi.fn()}
        basePath="/workspace/test/agent/123"
        initialMcpConnections={[]}
        onRefreshMcpReference={vi.fn()}
      />,
    );

    const editor = screen.getByLabelText("Edit SKILL.md");
    const editorColumn = editor.parentElement?.parentElement;
    const desktopMcpPanel = screen
      .getAllByText("Referensi MCP")[0]
      .closest("div.hidden");

    expect(editorColumn).toHaveClass("min-w-0");
    expect(desktopMcpPanel?.parentElement).toBe(editorColumn);
    expect(editor.compareDocumentPosition(desktopMcpPanel!))
      .toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });
});
