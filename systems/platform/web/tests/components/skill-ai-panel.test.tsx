import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { AiPanel } from "@/components/skill-studio/ai-panel";
import type { SkillPackageFile } from "@/lib/skills/types";
import type { ManagementActionResult } from "@/lib/management/action-result";
import type { SkillProposal } from "@/lib/skills/proposal";

const baseFiles: SkillPackageFile[] = [{
  id: "00000000-0000-4000-8000-000000000101",
  path: "SKILL.md",
  mimeType: "text/markdown",
  byteSize: 80,
  checksum: "a".repeat(64),
  isText: true,
  text: "---\nname: test\ndescription: Test.\n---\nBody",
  stagedFileToken: null,
}];

function createInterviewResponse(nextQuestion: string | null, readyToGenerate: boolean): ManagementActionResult<{
  nextQuestion: string | null;
  understandingSummary: string;
  proposal: SkillProposal | null;
  warnings: string[];
  readyToGenerate: boolean;
}> {
  return {
    status: "success",
    message: "OK",
    data: {
      nextQuestion,
      understandingSummary: "Pemahaman AI.",
      proposal: null,
      warnings: [],
      readyToGenerate,
    },
  };
}

describe("AI Panel interview flow", () => {
  it("asks one question at a time", async () => {
    const user = userEvent.setup();
    const onGenerate = vi.fn()
      .mockResolvedValueOnce(createInterviewResponse("Apa tujuan Skill?", false))
      .mockResolvedValueOnce(createInterviewResponse("Siapa pengguna target?", false))
      .mockResolvedValueOnce(createInterviewResponse(null, true));

    render(
      <AiPanel
        files={baseFiles}
        onGenerate={onGenerate}
        onImproveDescription={vi.fn()}
        onApplyProposal={vi.fn()}
      />,
    );

    const textarea = screen.getByRole("textbox", { name: /Masukkan jawaban/i });
    const sendButton = screen.getByRole("button", { name: "Kirim" });

    await user.type(textarea, "Saya ingin skill PPID.");
    await user.click(sendButton);

    expect(await screen.findByText("Apa tujuan Skill?")).toBeInTheDocument();
    expect(onGenerate).toHaveBeenCalledTimes(1);

    await user.type(textarea, "Untuk warga.");
    await user.click(sendButton);

    expect(await screen.findByText("Siapa pengguna target?")).toBeInTheDocument();
    expect(onGenerate).toHaveBeenCalledTimes(2);

    await user.type(textarea, "Masyarakat umum.");
    await user.click(sendButton);

    expect(await screen.findByText(/Buat draft/)).toBeInTheDocument();
    expect(onGenerate).toHaveBeenCalledTimes(3);
  });

  it("keeps transcript on retry after error", async () => {
    const user = userEvent.setup();
    const onGenerate = vi.fn()
      .mockRejectedValueOnce(new Error("Network error"))
      .mockResolvedValueOnce(createInterviewResponse("Apa tujuan Skill?", false));

    render(
      <AiPanel
        files={baseFiles}
        onGenerate={onGenerate}
        onImproveDescription={vi.fn()}
        onApplyProposal={vi.fn()}
      />,
    );

    const textarea = screen.getByRole("textbox", { name: /Masukkan jawaban/i });

    await user.type(textarea, "Pesan pertama.");
    await user.click(screen.getByRole("button", { name: "Kirim" }));

    expect(await screen.findByText("Gagal berkomunikasi dengan AI.")).toBeInTheDocument();
    expect(screen.getByText("Pesan pertama.")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Coba lagi" }));

    expect(screen.getByText("Pesan pertama.")).toBeInTheDocument();
  });

  it("applies only selected files from proposal", async () => {
    const user = userEvent.setup();
    const onApplyProposal = vi.fn();

    const proposal: SkillProposal = {
      operations: [
        { op: "update", path: "SKILL.md", text: "---\nname: baru\ndescription: Baru.\n---\nBody" },
        { op: "create", path: "sop.md", text: "# SOP" },
      ],
    };

    const onGenerate = vi.fn().mockResolvedValue({
      status: "success",
      message: "OK",
      data: {
        nextQuestion: null,
        understandingSummary: "Siap.",
        proposal,
        warnings: [],
        readyToGenerate: true,
      },
    } as ManagementActionResult<{
      nextQuestion: string | null;
      understandingSummary: string;
      proposal: SkillProposal;
      warnings: string[];
      readyToGenerate: boolean;
    }>);

    render(
      <AiPanel
        files={baseFiles}
        onGenerate={onGenerate}
        onImproveDescription={vi.fn()}
        onApplyProposal={onApplyProposal}
      />,
    );

    const textarea = screen.getByRole("textbox", { name: /Masukkan jawaban/i });
    await user.type(textarea, "Siap.");
    await user.click(screen.getByRole("button", { name: "Kirim" }));

    expect(await screen.findByText("Review Proposal AI")).toBeInTheDocument();

    const dialog = screen.getByRole("dialog");
    expect(dialog).toBeInTheDocument();

    const checkboxes = screen.getAllByRole("checkbox");
    expect(checkboxes).toHaveLength(2);

    await user.click(checkboxes[1]);

    await user.click(screen.getByRole("button", { name: /Terapkan file terpilih/ }));

    expect(onApplyProposal).toHaveBeenCalledTimes(1);
    const appliedProposal = onApplyProposal.mock.calls[0][0] as SkillProposal;
    const appliedSelected = onApplyProposal.mock.calls[0][1] as Set<string>;
    expect(appliedProposal.operations).toHaveLength(1);
    expect(appliedProposal.operations[0].path).toBe("SKILL.md");
    expect(appliedSelected.has("SKILL.md")).toBe(true);
    expect(appliedSelected.has("sop.md")).toBe(false);
  });

  it("shows error alert on failed generation", async () => {
    const user = userEvent.setup();
    const onGenerate = vi.fn().mockResolvedValue({
      status: "validation",
      message: "Input tidak valid.",
    });

    render(
      <AiPanel
        files={baseFiles}
        onGenerate={onGenerate}
        onImproveDescription={vi.fn()}
        onApplyProposal={vi.fn()}
      />,
    );

    const textarea = screen.getByRole("textbox", { name: /Masukkan jawaban/i });
    await user.type(textarea, "Test");
    await user.click(screen.getByRole("button", { name: "Kirim" }));

    expect(await screen.findByText("Input tidak valid.")).toBeInTheDocument();
  });
});
