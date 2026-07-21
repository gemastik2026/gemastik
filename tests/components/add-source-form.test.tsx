import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { AddSourceForm } from "@/components/knowledge/add-source-form";

describe("AddSourceForm", () => {
  it("accepts PDF, Markdown, and TXT file extensions", () => {
    render(<AddSourceForm onSubmit={vi.fn()} />);
    expect(screen.getByLabelText("File sumber")).toHaveAttribute("accept", ".pdf,.md,.markdown,.txt");
    expect(screen.getByText("Maksimal 20 MB. Format: PDF, Markdown, atau TXT.")).toBeInTheDocument();
  });

  it("rejects a file larger than 20 MB", async () => {
    const user = userEvent.setup();
    render(<AddSourceForm onSubmit={vi.fn()} />);
    const file = new File([new Uint8Array(20 * 1024 * 1024 + 1)], "besar.pdf", { type: "application/pdf" });
    await user.upload(screen.getByLabelText("File sumber"), file);
    expect(screen.getByRole("alert")).toHaveTextContent("Ukuran file maksimal 20 MB.");
  });

  it("rejects non-HTTP URLs", async () => {
    const user = userEvent.setup();
    render(<AddSourceForm onSubmit={vi.fn()} />);
    await user.click(screen.getByRole("tab", { name: "URL" }));
    await user.type(screen.getByLabelText("Judul sumber"), "SOP");
    await user.type(screen.getByLabelText("URL sumber"), "ftp://example.go.id/sop");
    await user.click(screen.getByRole("button", { name: "Tambahkan sumber" }));
    expect(screen.getByRole("alert")).toHaveTextContent("URL harus HTTP atau HTTPS");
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
