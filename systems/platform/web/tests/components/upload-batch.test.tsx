import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { UploadBatch } from "@/components/knowledge/upload-batch";

function setFileInput(input: HTMLElement, files: File[]) {
  Object.defineProperty(input, "files", { value: files, writable: false });
  fireEvent.change(input);
}

describe("UploadBatch", () => {
  it("accepts multiple files", () => {
    render(<UploadBatch onSubmit={vi.fn()} />);
    const input = screen.getByLabelText("File sumber") as HTMLInputElement;
    expect(input).toHaveAttribute("multiple");
    expect(input).toHaveAttribute("accept", ".pdf,.txt,.md,.markdown,.html,.htm,.png,.jpg,.jpeg,.webp,.docx,.xlsx,.pptx");
  });

  it("rejects invalid files on submit and shows per-file errors", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<UploadBatch onSubmit={onSubmit} />);
    const input = screen.getByLabelText("File sumber");
    setFileInput(input, [new File(["x"], "bad.exe", { type: "application/x-msdownload" })]);
    await user.click(screen.getByRole("button", { name: "Unggah batch" }));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByText(/Format .exe tidak didukung/)).toBeInTheDocument();
  });

  it("calls onSubmit with files when valid", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn().mockResolvedValue({ batchId: "abc", files: [] });
    render(<UploadBatch onSubmit={onSubmit} />);
    const input = screen.getByLabelText("File sumber");
    setFileInput(input, [new File(["x"], "good.pdf", { type: "application/pdf" })]);
    await user.click(screen.getByRole("button", { name: "Unggah batch" }));
    expect(onSubmit).toHaveBeenCalledWith(expect.arrayContaining([expect.any(File)]));
  });

  it("shows success state after batch submission", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn().mockResolvedValue({ batchId: "abc", files: [{ name: "good.pdf", sourceId: "src-1" }] });
    render(<UploadBatch onSubmit={onSubmit} />);
    const input = screen.getByLabelText("File sumber");
    setFileInput(input, [new File(["x"], "good.pdf", { type: "application/pdf" })]);
    await user.click(screen.getByRole("button", { name: "Unggah batch" }));
    expect(await screen.findByText(/1 file berhasil diunggah/)).toBeInTheDocument();
  });
});
