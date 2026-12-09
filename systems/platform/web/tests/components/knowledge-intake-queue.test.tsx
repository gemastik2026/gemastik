import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { KnowledgeIntakeQueue } from "@/components/knowledge/knowledge-intake-queue";
import type { KnowledgeIntakeListItem } from "@/lib/knowledge/types";

function row(overrides: Partial<KnowledgeIntakeListItem> = {}): KnowledgeIntakeListItem {
  return {
    id: "i1",
    title: "Draft A",
    kind: "file",
    processingState: "Menunggu review",
    detailHref: "/workspace/acme/knowledge/i1",
    reviewHref: "/workspace/acme/knowledge/i1/review",
    updatedAt: "2026-08-02T00:00:00Z",
    ...overrides,
  };
}

describe("KnowledgeIntakeQueue", () => {
  it("renders pre-item rows under a distinct Pending intake heading", () => {
    render(
      <KnowledgeIntakeQueue
        institutionSlug="acme"
        items={[
          row(),
          row({
            id: "i2",
            title: "Draft B",
            kind: "text",
            processingState: "Mengindeks",
            detailHref: "/workspace/acme/knowledge/i2",
            reviewHref: null,
          }),
        ]}
      />,
    );

    expect(screen.getByRole("heading", { name: "Pending intake" })).toBeInTheDocument();
    expect(screen.getAllByText("Draft A").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Draft B").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Menunggu review").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Mengindeks").length).toBeGreaterThan(0);
    expect(screen.getAllByRole("link", { name: "Draft A" })[0]).toHaveAttribute(
      "href",
      "/workspace/acme/knowledge/i1",
    );
    expect(screen.getAllByRole("link", { name: "Draft B" })[0]).toHaveAttribute(
      "href",
      "/workspace/acme/knowledge/i2",
    );
    expect(screen.getAllByRole("link", { name: "Review" }).length).toBeGreaterThan(0);
    expect(screen.getAllByRole("link", { name: "Review" })[0]).toHaveAttribute(
      "href",
      "/workspace/acme/knowledge/i1/review",
    );
  });

  it("never exposes Knowledge Item publication controls in the intake queue", () => {
    render(
      <KnowledgeIntakeQueue
        institutionSlug="acme"
        items={[
          row(),
          row({ id: "i2", kind: "url", processingState: "Memparsing", reviewHref: null }),
        ]}
      />,
    );
    for (const forbidden of [
      "Publish",
      "Unpublish",
      "Retry",
      "Reindex",
      "Replace",
      "Delete",
      "Cancel",
      "Fail",
    ]) {
      expect(screen.queryByRole("button", { name: forbidden })).not.toBeInTheDocument();
    }
    expect(screen.queryByText("Published")).not.toBeInTheDocument();
  });

  it("renders nothing when there is no pending intake", () => {
    const { container } = render(<KnowledgeIntakeQueue institutionSlug="acme" items={[]} />);
    expect(container).toBeEmptyDOMElement();
  });
});
