import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { ReviewWorkspace } from "@/components/knowledge/review-workspace";
import type { KnowledgeReviewDetail } from "@/lib/knowledge/types";

vi.mock("react-resizable-panels", () => ({
  Group: ({ children }: { children: React.ReactNode }) => (
    <div data-mock="panel-group">{children}</div>
  ),
  Panel: ({ children }: { children: React.ReactNode }) => <div data-mock="panel">{children}</div>,
  Separator: ({ children }: { children: React.ReactNode }) => (
    <div data-mock="separator">{children}</div>
  ),
}));

const baseDetail: KnowledgeReviewDetail = {
  sourceId: "src-1",
  draftId: "draft-1",
  title: "Test Document",
  mediaType: "application/pdf",
  reviewStatus: "awaiting_review",
  sourceStatus: "awaiting_review",
  version: 4,
  markdown: "# Original",
  originalPreviewUrl: "/preview",
  parserVersion: "mineru-local",
  pipelineVersion: "pipe-1",
  statistics: {
    textLength: 100,
    headingCount: 1,
    tableCount: 0,
    formulaCount: 0,
    visualDescriptionCount: 0,
  },
  warnings: [],
  error: null,
  approvedAt: null,
  finalChecksum: null,
  sourceChecksum: null,
};

describe("ReviewWorkspace", () => {
  it("renders the editor with current markdown", () => {
    render(
      <ReviewWorkspace
        detail={baseDetail}
        onSave={vi.fn()}
        onReset={vi.fn()}
        onReject={vi.fn()}
        onApprove={vi.fn()}
        onReparse={vi.fn()}
      />,
    );
    expect(screen.getByLabelText("Markdown hasil parsing")).toHaveValue("# Original");
  });

  it("shows version and status", () => {
    render(
      <ReviewWorkspace
        detail={baseDetail}
        onSave={vi.fn()}
        onReset={vi.fn()}
        onReject={vi.fn()}
        onApprove={vi.fn()}
        onReparse={vi.fn()}
      />,
    );
    expect(screen.getByText(/Versi 4/)).toBeDefined();
    expect(screen.getByText("Menunggu tinjauan")).toBeDefined();
  });

  it("disables editor when review is approved", () => {
    render(
      <ReviewWorkspace
        detail={{ ...baseDetail, reviewStatus: "approved" }}
        onSave={vi.fn()}
        onReset={vi.fn()}
        onReject={vi.fn()}
        onApprove={vi.fn()}
        onReparse={vi.fn()}
      />,
    );
    expect(screen.getByLabelText("Markdown hasil parsing")).toBeDisabled();
  });
});
