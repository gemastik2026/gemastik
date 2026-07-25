import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { UploadSurface } from "@/components/skill-studio/upload-surface";
import type { ManagementActionResult } from "@/lib/management/action-result";

function createSuccessResult(): ManagementActionResult<{
  files: Array<{
    id: string; path: string; mimeType: string; byteSize: number;
    checksum: string; isText: boolean; text: string | null;
  }>;
  rootChecksum: string;
  validation: { status: "valid" | "warning" | "invalid"; errors: Array<{ code: string; message: string; path: string | null }>; warnings: Array<{ code: string; message: string; path: string | null }> };
}> {
  return {
    status: "success",
    message: "Paket skill siap diimpor.",
    data: {
      files: [
        {
          id: "00000000-0000-4000-8000-000000000201",
          path: "SKILL.md",
          mimeType: "text/markdown",
          byteSize: 80,
          checksum: "a".repeat(64),
          isText: true,
          text: "---\nname: test\ndescription: Test\n---\nBody",
        },
        {
          id: "00000000-0000-4000-8000-000000000202",
          path: "assets/logo.png",
          mimeType: "image/png",
          byteSize: 1024,
          checksum: "b".repeat(64),
          isText: false,
          text: null,
        },
      ],
      rootChecksum: "c".repeat(64),
      validation: { status: "valid", errors: [], warnings: [] },
    },
  };
}

describe("UploadSurface", () => {
  it("accepts SKILL.md, .zip, .skill and shows preview before apply", async () => {
    const user = userEvent.setup();
    const onInspect = vi.fn().mockResolvedValue(createSuccessResult());
    const onApply = vi.fn();

    render(<UploadSurface onInspect={onInspect} onApply={onApply} />);

    const dropZone = screen.getByLabelText("Unggah paket skill");
    expect(dropZone).toBeInTheDocument();

    const fileInput = screen.getByLabelText("Pilih file paket skill");
    expect(fileInput).toHaveAttribute("accept", "text/markdown,.zip,.skill");

    const file = new File(["test content"], "test.skill", { type: "application/octet-stream" });
    await user.upload(fileInput, file);

    expect(onInspect).toHaveBeenCalledTimes(1);

    expect(await screen.findByText("Pratinjau Impor")).toBeInTheDocument();
    expect(screen.getByText("2 berkas · 1.1 KB")).toBeInTheDocument();
    expect(screen.getByText("SKILL.md")).toBeInTheDocument();
    expect(screen.getByText("assets/logo.png")).toBeInTheDocument();

    const applyButton = screen.getByRole("button", { name: "Terapkan hasil impor" });
    await user.click(applyButton);

    expect(onApply).toHaveBeenCalledTimes(1);
    expect(onApply).toHaveBeenCalledWith(expect.arrayContaining([
      expect.objectContaining({ path: "SKILL.md", isText: true }),
      expect.objectContaining({ path: "assets/logo.png", isText: false }),
    ]));
  });

  it("retains rejected-upload errors without leaking internal keys", async () => {
    const user = userEvent.setup();
    const onInspect = vi.fn<(...args: unknown[]) => Promise<ManagementActionResult<never>>>().mockResolvedValue({
      status: "validation",
      message: "Paket melebihi 500 file.",
    });
    const onApply = vi.fn();

    render(<UploadSurface onInspect={onInspect as (formData: FormData) => Promise<ManagementActionResult<never>>} onApply={onApply} />);

    const fileInput = screen.getByLabelText("Pilih file paket skill");
    const file = new File(["x"], "big.zip", { type: "application/zip" });
    await user.upload(fileInput, file);

    expect(await screen.findByText("Gagal mengimpor")).toBeInTheDocument();
    expect(screen.getByText("Paket melebihi 500 file.")).toBeInTheDocument();
    expect(screen.queryByText("Pratinjau Impor")).not.toBeInTheDocument();
    expect(onApply).not.toHaveBeenCalled();
  });
});
