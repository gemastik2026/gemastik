import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { SkillStudio } from "@/components/skill-studio/skill-studio";
import { sha256 } from "@/lib/skills/checksum";
import type { SkillEditorState } from "@/lib/skills/types";
import type { ManagementActionResult } from "@/lib/management/action-result";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

const skillText = `---
name: layanan-ppid
description: Menjawab layanan PPID.
---
Gunakan sumber resmi.
`;

function createManualStudioFixture(): SkillEditorState {
  return {
    mode: "create",
    source: "manual",
    agentId: "00000000-0000-4000-8000-000000000003",
    skillId: null,
    packageId: null,
    packageRevisionId: null,
    stagedUploadId: null,
    expectedLockVersion: 1,
    activePath: "SKILL.md",
    files: [{
      id: "00000000-0000-4000-8000-000000000101",
      path: "SKILL.md",
      mimeType: "text/markdown",
      byteSize: Buffer.byteLength(skillText),
      checksum: sha256(Buffer.from(skillText)),
      isText: true,
      text: skillText,
      stagedFileToken: null,
    }],
    validation: { status: "valid", errors: [], warnings: [] },
    dirty: false,
  };
}

describe("SkillStudio manual editor", () => {
  it("synchronizes metadata and SKILL.md through one canonical state", () => {
    render(
      <SkillStudio
        initialState={createManualStudioFixture()}
        onSave={vi.fn()}
        onReload={vi.fn()}
        onInspect={vi.fn()}
        basePath="/workspace/test/agent/123"
      />,
    );

    const nameInput = screen.getByLabelText("Nama skill");
    expect(nameInput).toHaveValue("layanan-ppid");

    fireEvent.change(nameInput, { target: { value: "ppid-baru" } });

    const editor = screen.getByLabelText("Edit SKILL.md");
    expect(editor).toHaveValue(`---\nname: ppid-baru\ndescription: Menjawab layanan PPID.\n---\nGunakan sumber resmi.\n`);
  });

  it("keeps SKILL.md undeletable", async () => {
    render(
      <SkillStudio
        initialState={createManualStudioFixture()}
        onSave={vi.fn()}
        onReload={vi.fn()}
        onInspect={vi.fn()}
        basePath="/workspace/test/agent/123"
      />,
    );

    const treeItems = screen.getAllByRole("treeitem");
    const skillItem = treeItems.find((item) => item.textContent?.includes("SKILL.md"));
    expect(skillItem).toBeDefined();
    expect(skillItem!.querySelector('[aria-label^="Hapus"]')).toBeNull();
  });

  it("shows binary files as metadata rather than editable textarea", async () => {
    const initialState = createManualStudioFixture();
    initialState.files.push({
      id: "00000000-0000-4000-8000-000000000102",
      path: "data.bin",
      mimeType: "application/octet-stream",
      byteSize: 1024,
      checksum: "a".repeat(64),
      isText: false,
      text: null,
      stagedFileToken: null,
    });
    initialState.activePath = "data.bin";

    render(
      <SkillStudio
        initialState={initialState}
        onSave={vi.fn()}
        onReload={vi.fn()}
        onInspect={vi.fn()}
        basePath="/workspace/test/agent/123"
      />,
    );

    expect(screen.queryByRole("textbox", { name: /edit/i })).not.toBeInTheDocument();
    expect(screen.getByText("application/octet-stream")).toBeInTheDocument();
  });

  it("announces explicit save states", async () => {
    const user = userEvent.setup();
    let resolveSave!: (value: ManagementActionResult<{ lockVersion: number }>) => void;
    const savePromise = new Promise<ManagementActionResult<{ lockVersion: number }>>((resolve) => { resolveSave = resolve; });
    const onSave = vi.fn<(...args: unknown[]) => Promise<ManagementActionResult<{ lockVersion: number }>>>().mockReturnValue(savePromise as never);

    render(
      <SkillStudio
        initialState={createManualStudioFixture()}
        onSave={onSave as unknown as (state: SkillEditorState) => Promise<ManagementActionResult<{ lockVersion: number }>>}
        onReload={vi.fn()}
        onInspect={vi.fn()}
        basePath="/workspace/test/agent/123"
      />,
    );

    expect(screen.getByRole("status")).toHaveTextContent("Tersimpan");

    await user.type(screen.getByLabelText("Edit SKILL.md"), " tambahan");
    expect(screen.getByRole("status")).toHaveTextContent("Belum disimpan");

    await user.click(screen.getByRole("button", { name: "Simpan skill" }));
    expect(screen.getByRole("status")).toHaveTextContent("Menyimpan");

    resolveSave({ status: "success", message: "Skill tersimpan.", data: { lockVersion: 2 } });
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Tersimpan"));
  });

  it("preserves local changes on conflict", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn().mockResolvedValue({ status: "conflict", message: "Skill telah diubah oleh pengguna lain." });

    render(
      <SkillStudio
        initialState={createManualStudioFixture()}
        onSave={onSave}
        onReload={vi.fn()}
        onInspect={vi.fn()}
        basePath="/workspace/test/agent/123"
      />,
    );

    await user.clear(screen.getByLabelText("Edit SKILL.md"));
    await user.type(screen.getByLabelText("Edit SKILL.md"), "Perubahan lokal");

    await user.click(screen.getByRole("button", { name: "Simpan skill" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Skill telah diubah oleh pengguna lain");
    expect(screen.getByLabelText("Edit SKILL.md")).toHaveValue("Perubahan lokal");
    expect(screen.getByRole("button", { name: "Simpan skill" })).toBeDisabled();
  });

  it("reloads server state and offers use-server or rebase choices", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn().mockResolvedValue({ status: "conflict", message: "Skill telah diubah." });
    const serverState = createManualStudioFixture();
    serverState.expectedLockVersion = 2;
    const onReload = vi.fn().mockResolvedValue(serverState);

    render(
      <SkillStudio
        initialState={createManualStudioFixture()}
        onSave={onSave}
        onReload={onReload}
        onInspect={vi.fn()}
        basePath="/workspace/test/agent/123"
      />,
    );

    await user.type(screen.getByLabelText("Edit SKILL.md"), " perubahan lokal");
    await user.click(screen.getByRole("button", { name: "Simpan skill" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Konflik penyimpanan");

    await user.click(screen.getByRole("button", { name: "Muat versi terbaru" }));
    await waitFor(() => expect(onReload).toHaveBeenCalled());

    expect(screen.getByRole("button", { name: "Gunakan versi server"})).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Terapkan ulang perubahan lokal"})).toBeInTheDocument();
  });

  it("uses server state on conflict recovery", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn().mockResolvedValue({ status: "conflict", message: "Skill telah diubah." });
    const serverState = createManualStudioFixture();
    serverState.expectedLockVersion = 2;
    serverState.files[0].text = `---\nname: layanan-ppid\n---\nVersi server.\n`;
    const onReload = vi.fn().mockResolvedValue(serverState);

    render(
      <SkillStudio
        initialState={createManualStudioFixture()}
        onSave={onSave}
        onReload={onReload}
        onInspect={vi.fn()}
        basePath="/workspace/test/agent/123"
      />,
    );

    await user.type(screen.getByLabelText("Edit SKILL.md"), " lokal");
    await user.click(screen.getByRole("button", { name: "Simpan skill" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Konflik penyimpanan");

    await user.click(screen.getByRole("button", { name: "Muat versi terbaru" }));
    await user.click(await screen.findByRole("button", { name: "Gunakan versi server" }));

    const editor = screen.getByLabelText("Edit SKILL.md");
    expect(editor).toHaveValue(`---\nname: layanan-ppid\n---\nVersi server.\n`);
    expect(screen.getByRole("button", { name: "Simpan skill" })).toBeEnabled();
  });

  it("retries save with refreshed lock after conflict rebase", async () => {
    const user = userEvent.setup();
    const serverState = createManualStudioFixture();
    serverState.expectedLockVersion = 2;
    serverState.files[0].text = `---\nname: layanan-ppid\n---\nVersi server.\n`;
    let saveAttempts = 0;
    const onSave = vi.fn().mockImplementation(async () => {
      saveAttempts++;
      if (saveAttempts === 1) {
        return { status: "conflict" as const, message: "Skill telah diubah." };
      }
      return { status: "success" as const, message: "Skill tersimpan.", data: { lockVersion: 2 } };
    });
    const onReload = vi.fn().mockResolvedValue(serverState);

    render(
      <SkillStudio
        initialState={createManualStudioFixture()}
        onSave={onSave}
        onReload={onReload}
        onInspect={vi.fn()}
        basePath="/workspace/test/agent/123"
      />,
    );

    await user.type(screen.getByLabelText("Edit SKILL.md"), " plus lokal");
    await user.click(screen.getByRole("button", { name: "Simpan skill" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Konflik penyimpanan");

    await user.click(screen.getByRole("button", { name: "Muat versi terbaru" }));
    await user.click(await screen.findByRole("button", { name: "Terapkan ulang perubahan lokal" }));

    expect(screen.getByRole("button", { name: "Simpan skill" })).toBeEnabled();

    await user.click(screen.getByRole("button", { name: "Simpan skill" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Tersimpan"));
    expect(saveAttempts).toBe(2);
  });

  it("reuses identifiers returned by the first create save", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn()
      .mockResolvedValueOnce({
        status: "success",
        message: "Skill tersimpan.",
        data: {
          lockVersion: 2,
          skillId: "00000000-0000-4000-8000-000000000201",
          packageId: "00000000-0000-4000-8000-000000000202",
          revisionId: "00000000-0000-4000-8000-000000000203",
        },
      })
      .mockResolvedValueOnce({
        status: "success",
        message: "Skill tersimpan.",
        data: { lockVersion: 3 },
      });

    render(
      <SkillStudio
        initialState={createManualStudioFixture()}
        onSave={onSave}
        onReload={vi.fn()}
        onInspect={vi.fn()}
        basePath="/workspace/test/agent/123"
      />,
    );

    await user.type(screen.getByLabelText("Edit SKILL.md"), " pertama");
    await user.click(screen.getByRole("button", { name: "Simpan skill" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Tersimpan"));

    await user.type(screen.getByLabelText("Edit SKILL.md"), " kedua");
    await user.click(screen.getByRole("button", { name: "Simpan skill" }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(2));

    expect(onSave.mock.calls[1][0]).toMatchObject({
      skillId: "00000000-0000-4000-8000-000000000201",
      packageId: "00000000-0000-4000-8000-000000000202",
      packageRevisionId: "00000000-0000-4000-8000-000000000203",
      expectedLockVersion: 2,
    });
  });

  it("links each validation issue to its file", async () => {
    const initialState = createManualStudioFixture();
    initialState.files.push({
      id: "00000000-0000-4000-8000-000000000103",
      path: "data.txt",
      mimeType: "text/plain",
      byteSize: 0,
      checksum: sha256(Buffer.from("")),
      isText: true,
      text: "",
      stagedFileToken: null,
    });
    initialState.validation = {
      status: "invalid",
      errors: [
        { code: "FILE_ISSUE", message: "File data.txt bermasalah.", path: "data.txt" },
      ],
      warnings: [],
    };

    render(
      <SkillStudio
        initialState={initialState}
        onSave={vi.fn()}
        onReload={vi.fn()}
        onInspect={vi.fn()}
        basePath="/workspace/test/agent/123"
      />,
    );

    const alerts = screen.getAllByRole("alert");
    const validationAlert = alerts.find((a) =>
      a.querySelector('[data-slot="alert-title"]')?.textContent === "Validasi Skill",
    );
    expect(validationAlert).toBeInTheDocument();

    const link = validationAlert!.querySelector("button")!;
    expect(link).toHaveTextContent("File data.txt bermasalah.");

    await userEvent.click(link);
    const dataTreeItem = screen.getByRole("treeitem", { name: /data\.txt/ });
    expect(dataTreeItem).toHaveAttribute("aria-selected", "true");
  });
});
