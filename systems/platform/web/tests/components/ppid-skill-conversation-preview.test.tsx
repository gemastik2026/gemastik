import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  PpidSkillConversationPreview,
  getPpidSkillPreviewKey,
  type PpidSkillPreviewKey,
} from "@/components/skill-studio/ppid-skill-conversation-preview";

const previews: Array<{ skillName: PpidSkillPreviewKey; firstTool: string }> = [
  {
    skillName: "Permohonan Informasi Publik",
    firstTool: "ppid.validate_information_request",
  },
  {
    skillName: "Pelacakan Status Permohonan",
    firstTool: "ppid.lookup_status",
  },
  {
    skillName: "Pengajuan Keberatan",
    firstTool: "ppid.lookup_status",
  },
];

describe("PpidSkillConversationPreview", () => {
  it("recognizes the normalized package names persisted in SKILL.md", () => {
    expect(getPpidSkillPreviewKey("permohonan-informasi-publik")).toBe(
      "Permohonan Informasi Publik",
    );
    expect(getPpidSkillPreviewKey("pelacakan-status-permohonan")).toBe(
      "Pelacakan Status Permohonan",
    );
    expect(getPpidSkillPreviewKey("pengajuan-keberatan")).toBe("Pengajuan Keberatan");
  });

  it.each(previews)("renders the safe $skillName preview", ({ skillName, firstTool }) => {
    render(<PpidSkillConversationPreview skillName={skillName} />);

    expect(screen.getByRole("heading", { name: skillName })).toBeInTheDocument();
    expect(screen.getByText("Pratinjau alur—tidak mengirim data")).toBeInTheDocument();
    expect(
      within(screen.getAllByTestId("ppid-preview-tool-receipt")[0]).getByText(firstTool),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
});
