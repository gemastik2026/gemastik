import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { AddSourceForm } from "@/components/knowledge/add-source-form";
import { MAX_KNOWLEDGE_FILE_BYTES } from "@/lib/knowledge/schema";

function setFileInput(input: HTMLElement, files: File[]) {
  Object.defineProperty(input, "files", { value: files, writable: false });
  fireEvent.change(input);
}

describe("AddSourceForm", () => {
  it("accepts all 11 approved file extensions", () => {
    render(<AddSourceForm onSubmit={vi.fn()} />);
    const input = screen.getByLabelText("File sumber");
    expect(input).toHaveAttribute(
      "accept",
      ".pdf,.txt,.md,.markdown,.html,.htm,.png,.jpg,.jpeg,.webp,.docx,.xlsx,.pptx",
    );
    expect(input).toHaveAttribute("multiple");
    expect(screen.getByText(/Maksimal 20 file/)).toBeInTheDocument();
  });

  it("rejects a selection larger than the 100 MB batch limit", async () => {
    const user = userEvent.setup();
    render(<AddSourceForm onSubmit={vi.fn()} />);
    const file = new File([new Uint8Array(MAX_KNOWLEDGE_FILE_BYTES + 1)], "besar.pdf", {
      type: "application/pdf",
    });
    await user.upload(screen.getByLabelText("File sumber"), file);
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Total ukuran file maksimal 100 MB per batch.",
    );
  });

  it("does not offer direct URL sources", () => {
    render(<AddSourceForm onSubmit={vi.fn()} />);
    expect(screen.queryByRole("tab", { name: "URL" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("URL sumber")).not.toBeInTheDocument();
  });

  it("offers File and Teks tabs but no Batch tab", () => {
    render(<AddSourceForm onSubmit={vi.fn()} />);
    expect(screen.getByRole("tab", { name: "File" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Teks" })).toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "Batch" })).not.toBeInTheDocument();
  });

  it("submits one selected file in the files payload and keeps its custom title", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(<AddSourceForm onSubmit={onSubmit} />);
    const file = new File(["x"], "sop.pdf", { type: "application/pdf" });

    await user.type(screen.getByLabelText("Judul sumber"), "SOP Pelayanan");
    await user.upload(screen.getByLabelText("File sumber"), file);
    await user.click(screen.getByRole("button", { name: "Tambahkan sumber" }));

    expect(onSubmit).toHaveBeenCalledWith({
      kind: "file",
      title: "SOP Pelayanan",
      files: [file],
    });
  });

  it("submits multiple File-tab selections together and renders the result", async () => {
    const user = userEvent.setup();
    const files = [
      new File(["a"], "pertama.pdf", { type: "application/pdf" }),
      new File(["b"], "kedua.txt", { type: "text/plain" }),
    ];
    const onSubmit = vi.fn().mockResolvedValue({
      batchId: "batch-1",
      files: [
        { name: "pertama.pdf", sourceId: "source-1" },
        { name: "kedua.txt", error: "Gagal parse." },
      ],
    });
    render(<AddSourceForm onSubmit={onSubmit} />);

    await user.upload(screen.getByLabelText("File sumber"), files);
    await user.click(screen.getByRole("button", { name: "Tambahkan sumber" }));

    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "file",
        files,
      }),
    );
    expect(await screen.findByText(/1 file berhasil diunggah/)).toBeInTheDocument();
    expect(screen.getByText(/1 file gagal/)).toBeInTheDocument();
    expect(screen.getByText("kedua.txt: Gagal parse.")).toBeInTheDocument();
  });

  it("rejects a mixed selection with an unsupported file before submitting", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<AddSourceForm onSubmit={onSubmit} />);

    setFileInput(screen.getByLabelText("File sumber"), [
      new File(["x"], "good.pdf", { type: "application/pdf" }),
      new File(["x"], "bad.exe", { type: "application/x-msdownload" }),
    ]);
    await user.click(screen.getByRole("button", { name: "Tambahkan sumber" }));

    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByText(/bad\.exe: Format \.exe tidak didukung/)).toBeInTheDocument();
  });

  it("sanitizes pasted text before submission", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(<AddSourceForm onSubmit={onSubmit} />);
    await user.click(screen.getByRole("tab", { name: "Teks" }));
    await user.type(screen.getByLabelText("Judul sumber"), "SOP");
    await user.type(screen.getByLabelText("Isi sumber"), "<script>alert(1)</script>Prosedur");
    await user.click(screen.getByRole("button", { name: "Tambahkan sumber" }));
    expect(onSubmit).toHaveBeenCalledWith({ kind: "text", title: "SOP", text: "Prosedur" });
  });

  it("uses text status labels instead of color alone", () => {
    render(<AddSourceForm onSubmit={vi.fn()} status="failed" />);
    expect(screen.getByText("Gagal")).toBeInTheDocument();
  });

  it("restores keyboard focus after cancelling deletion", async () => {
    const user = userEvent.setup();
    render(<AddSourceForm onSubmit={vi.fn()} allowDelete />);
    const trigger = screen.getByRole("button", { name: "Hapus sumber" });
    await user.click(trigger);
    await user.click(screen.getByRole("button", { name: "Batal" }));
    expect(trigger).toHaveFocus();
  });
});
