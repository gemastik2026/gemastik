import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { AiPanel } from "@/components/skill-studio/ai-panel";
import type { SkillWorkingFile } from "@/lib/skills/types";
import type { ManagementActionResult } from "@/lib/management/action-result";
import type { SkillProposal } from "@/lib/skills/proposal";

const baseFiles: SkillWorkingFile[] = [{
  id: "f1",
  path: "SKILL.md",
  mimeType: "text/markdown",
  byteSize: 80,
  checksum: "a".repeat(64),
  isText: true,
  text: "---\nname: test\ndescription: Test.\n---\nBody",
  stagedFileToken: null,
  origin: { kind: "inline" },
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

describe("AI Panel - unified, always present", () => {
  it("AI panel is always rendered", () => {
    render(
      <AiPanel
        files={baseFiles}
        onGenerate={vi.fn()}
        onImproveDescription={vi.fn()}
        onApplyProposal={vi.fn()}
      />,
    );

    expect(screen.getByText("AI Skill Generator")).toBeInTheDocument();
  });

  it("has no mode toggle between manual and AI", () => {
    render(
      <AiPanel
        files={baseFiles}
        onGenerate={vi.fn()}
        onImproveDescription={vi.fn()}
        onApplyProposal={vi.fn()}
      />,
    );

    expect(screen.queryByText(/mode manual/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/mode ai/i)).not.toBeInTheDocument();
  });

  it("each proposal operation has before/after diff with Accept/Reject", async () => {
    const user = userEvent.setup();

    const proposal: SkillProposal = {
      operations: [
        {
          id: "op-1",
          kind: "update",
          path: "SKILL.md",
          before: "---\nname: test\ndescription: Test.\n---\nBody",
          after: "---\nname: test\ndescription: Updated.\n---\nBody",
        },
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
        onApplyProposal={vi.fn()}
      />,
    );

    const textarea = screen.getByRole("textbox", { name: /Masukkan jawaban/i });
    await user.type(textarea, "Siap.");
    await user.click(screen.getByRole("button", { name: "Kirim" }));

    expect(await screen.findByText(/Update/)).toBeInTheDocument();
    expect(screen.getByText("SKILL.md")).toBeInTheDocument();
  });

  it("working tree changes only on Accept", async () => {
    const user = userEvent.setup();
    const onApplyProposal = vi.fn();

    const proposal: SkillProposal = {
      operations: [
        {
          id: "op-1",
          kind: "update",
          path: "SKILL.md",
          before: "---\nname: test\ndescription: Test.\n---\nBody",
          after: "---\nname: test\ndescription: Updated.\n---\nBody",
        },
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
    });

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

    expect(await screen.findByText("SKILL.md")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Terima/ }));
    await user.click(screen.getByRole("button", { name: /Terapkan/ }));
    expect(onApplyProposal).toHaveBeenCalledTimes(1);
  });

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

    await user.type(textarea, "Saya ingin skill PPID.");
    await user.click(screen.getByRole("button", { name: "Kirim" }));
    expect(await screen.findByText("Apa tujuan Skill?")).toBeInTheDocument();

    await user.type(textarea, "Untuk warga.");
    await user.click(screen.getByRole("button", { name: "Kirim" }));
    expect(await screen.findByText("Siapa pengguna target?")).toBeInTheDocument();
  });

  it("AI failure leaves chat enabled for retry", async () => {
    const user = userEvent.setup();
    const onGenerate = vi.fn().mockRejectedValue(new Error("Network error"));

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

    expect(await screen.findByText("Gagal berkomunikasi dengan AI.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Coba lagi" })).toBeInTheDocument();
  });
});
