import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { BatchDetail } from "@/components/knowledge/batch-detail";
import type { KnowledgeBatchDetail } from "@/lib/knowledge/types";

const mockDetail: KnowledgeBatchDetail = {
  batchId: "batch-1",
  aggregateStatus: "processing",
  fileCount: 2,
  totalBytes: 2048,
  files: [
    {
      sourceId: "src-1",
      title: "doc1.pdf",
      sourceStatus: "ready",
      reviewStatus: null,
      progress: 100,
      error: null,
    },
    {
      sourceId: "src-2",
      title: "doc2.pdf",
      sourceStatus: "failed",
      reviewStatus: "rejected",
      progress: null,
      error: "PARSE_ERROR: File tidak dapat dibaca",
    },
  ],
};

describe("BatchDetail", () => {
  it("renders batch aggregate info", () => {
    render(<BatchDetail detail={mockDetail} />);
    expect(screen.getByText((content: string) => content.startsWith("2 file"))).toBeInTheDocument();
    expect(screen.getByText("Diproses")).toBeInTheDocument();
  });

  it("renders per-file entries", () => {
    render(<BatchDetail detail={mockDetail} />);
    expect(screen.getByText("doc1.pdf")).toBeInTheDocument();
    expect(screen.getByText("doc2.pdf")).toBeInTheDocument();
  });

  it("renders file errors", () => {
    render(<BatchDetail detail={mockDetail} />);
    expect(screen.getByText("PARSE_ERROR: File tidak dapat dibaca")).toBeInTheDocument();
  });

  it("renders progress bars", () => {
    render(<BatchDetail detail={mockDetail} />);
    const progressBars = document.querySelectorAll(".rounded-full.bg-muted > div");
    expect(progressBars.length).toBe(1);
  });
});
