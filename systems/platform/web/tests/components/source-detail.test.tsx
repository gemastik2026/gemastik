import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { SourceDetail } from "@/components/knowledge/source-detail";
import type { KnowledgeSourceDetail } from "@/lib/knowledge/types";

const source: KnowledgeSourceDetail = {
  id: "source-1",
  title: "Panduan layanan",
  kind: "file",
  status: "pending",
  updatedAt: "2026-07-26T01:18:00+07:00",
  mimeType: "application/pdf",
  byteSize: 5_067_505,
  sourceUrl: null,
  errorCode: null,
  errorMessage: null,
  isActive: true,
};

describe("SourceDetail", () => {
  it("does not show review button for non-reviewable statuses", () => {
    render(<SourceDetail source={source} onReindex={vi.fn()} onReplace={vi.fn()} onDelete={vi.fn()} />);

    expect(screen.queryByText("Review Hasil Parsing")).toBeNull();
  });

  it("shows review button for awaiting_review status", () => {
    render(<SourceDetail source={{ ...source, status: "awaiting_review" }} onReindex={vi.fn()} onReplace={vi.fn()} onDelete={vi.fn()} />);

    expect(screen.getByText("Review Hasil Parsing")).toBeDefined();
  });

  it("keeps source actions aligned on desktop and stacked on small screens", () => {
    render(<SourceDetail source={source} onReindex={vi.fn()} onReplace={vi.fn()} onDelete={vi.fn()} />);

    const fileInput = screen.getByLabelText("Ganti file");
    const field = fileInput.closest('[data-slot="field"]');
    const actions = field?.parentElement;

    expect(actions).toHaveClass("grid", "md:grid-cols-[auto_minmax(0,1fr)_auto]", "md:items-end");
    expect(field).toHaveClass("min-w-0");
    expect(fileInput.parentElement).toHaveClass("flex-col", "sm:flex-row");
  });

  it("shows a helpful error when no replacement file is selected", async () => {
    const user = userEvent.setup();
    render(<SourceDetail source={source} onReindex={vi.fn()} onReplace={vi.fn()} onDelete={vi.fn()} />);

    await user.click(screen.getAllByRole("button", { name: "Ganti file" })[0]);

    expect(screen.getByRole("alert")).toHaveTextContent("Pilih file pengganti.");
  });
});
