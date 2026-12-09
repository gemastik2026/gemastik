import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { UploadSurface } from "@/components/skill-studio/upload-surface";
import type { ManagementActionResult } from "@/lib/management/action-result";
import type { SkillWorkingFile, SkillFileOrigin } from "@/lib/skills/types";

function createSuccessResult(kind: "entrypoint" | "package"): ManagementActionResult<{
  importId: string;
  kind: "entrypoint" | "package";
  files: SkillWorkingFile[];
  rootChecksum: string;
  validation: {
    status: "valid" | "warning" | "invalid";
    errors: Array<{ code: string; message: string; path: string | null }>;
    warnings: Array<{ code: string; message: string; path: string | null }>;
  };
}> {
  const origin: SkillFileOrigin = {
    kind: "import",
    importId: "import-1",
    sourcePath: "test.skill",
    checksum: "a".repeat(64),
  };
  return {
    status: "success",
    message: "Siap diimpor.",
    data: {
      importId: "import-1",
      kind,
      files: [
        {
          id: "f1",
          path: "SKILL.md",
          mimeType: "text/markdown",
          byteSize: 80,
          checksum: "a".repeat(64),
          isText: true,
          text: "---\nname: test\ndescription: Test\n---\nBody",
          stagedFileToken: null,
          origin,
        },
        {
          id: "f2",
          path: "assets/logo.png",
          mimeType: "image/png",
          byteSize: 1024,
          checksum: "b".repeat(64),
          isText: false,
          text: null,
          stagedFileToken: null,
          origin,
        },
      ],
      rootChecksum: "c".repeat(64),
      validation: { status: "valid", errors: [], warnings: [] },
    },
  };
}

describe("UploadSurface - import behavior", () => {
  it("entrypoint import preserves companion files", async () => {
    const user = userEvent.setup();
    const onInspect = vi.fn().mockResolvedValue(createSuccessResult("entrypoint"));
    const onApply = vi.fn();

    render(<UploadSurface onInspect={onInspect} onApply={onApply} />);

    const fileInput = screen.getByLabelText("Pilih file paket skill");
    const file = new File(["test"], "test.skill", { type: "application/octet-stream" });
    await user.upload(fileInput, file);

    expect(await screen.findByText("Pratinjau Impor")).toBeInTheDocument();
    expect(screen.getByText(/2 berkas/)).toBeInTheDocument();
    expect(screen.getByText("SKILL.md")).toBeInTheDocument();
  });

  it("ZIP import replaces whole tree only after preview confirmation", async () => {
    const user = userEvent.setup();
    const onInspect = vi.fn().mockResolvedValue(createSuccessResult("package"));
    const onApply = vi.fn();

    render(<UploadSurface onInspect={onInspect} onApply={onApply} />);

    const fileInput = screen.getByLabelText("Pilih file paket skill");
    const file = new File(["zip content"], "package.zip", { type: "application/zip" });
    await user.upload(fileInput, file);

    expect(await screen.findByText("Pratinjau Impor")).toBeInTheDocument();

    const applyButton = screen.getByRole("button", { name: "Terapkan hasil impor" });
    await user.click(applyButton);

    expect(onApply).toHaveBeenCalledTimes(1);
    expect(onApply).toHaveBeenCalledWith(
      expect.objectContaining({
        importId: "import-1",
        kind: "package",
      }),
    );
  });

  it("shows validation errors during import preview", async () => {
    const user = userEvent.setup();
    const validation = {
      status: "invalid" as const,
      errors: [
        { code: "SKILL_MD_COUNT", message: "Tidak ada SKILL.md.", path: null as string | null },
      ],
      warnings: [],
    };
    const onInspect = vi.fn().mockResolvedValue({
      status: "success",
      message: "Siap.",
      data: {
        importId: "import-2",
        kind: "entrypoint" as const,
        files: [],
        rootChecksum: "d".repeat(64),
        validation,
      },
    });
    const onApply = vi.fn();

    render(<UploadSurface onInspect={onInspect} onApply={onApply} />);

    const fileInput = screen.getByLabelText("Pilih file paket skill");
    await user.upload(fileInput, new File(["x"], "bad.skill", { type: "text/markdown" }));

    expect(await screen.findByText("Tidak ada SKILL.md.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Terapkan hasil impor" })).toBeDisabled();
    expect(onApply).not.toHaveBeenCalled();
  });
});
