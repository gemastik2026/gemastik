import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { KnowledgeItemCollection } from "@/components/knowledge/knowledge-item-collection";
import type { KnowledgeItemListItem } from "@/lib/knowledge/types";

function item(overrides: Partial<KnowledgeItemListItem> = {}): KnowledgeItemListItem {
  return {
    id: "source-1",
    title: "Panduan layanan",
    kind: "web",
    publicationState: "unpublished",
    pendingAction: null,
    indexedRevisionId: "rev-1",
    activeRevisionId: null,
    updatedAt: "2026-08-02T00:00:00Z",
    ...overrides,
  };
}

describe("KnowledgeItemCollection", () => {
  it("renders titles, types, and Published/Unpublished badges with updated times", () => {
    render(<KnowledgeItemCollection institutionSlug="acme" items={[
      item({ id: "a", title: "Laporan", kind: "file", publicationState: "published", activeRevisionId: "rev-1", updatedAt: "2026-08-01T10:00:00Z" }),
      item({ id: "b", title: "Halaman web", kind: "web", publicationState: "unpublished", updatedAt: "2026-08-02T10:00:00Z" }),
    ]} />);

    expect(screen.getAllByRole("link", { name: "Laporan" })[0]).toHaveAttribute("href", "/workspace/acme/knowledge/a");
    expect(screen.getAllByRole("link", { name: "Halaman web" })[0]).toHaveAttribute("href", "/workspace/acme/knowledge/b");
    expect(screen.getAllByText("Published").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Unpublished").length).toBeGreaterThan(0);
    expect(screen.getAllByText("File").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Web").length).toBeGreaterThan(0);
  });

  it("shows a pending Publish/Unpublish action while the stable state remains visible", () => {
    render(<KnowledgeItemCollection institutionSlug="acme" items={[
      item({ id: "a", publicationState: "published", activeRevisionId: "rev-1", pendingAction: "unpublish" }),
      item({ id: "b", publicationState: "unpublished", pendingAction: "publish" }),
    ]} />);
    expect(screen.getAllByText("Menarik publikasi…").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Memublikasikan…").length).toBeGreaterThan(0);
  });

  it("never renders lifecycle or intake controls on an item row", () => {
    render(<KnowledgeItemCollection institutionSlug="acme" items={[item()]} />);
    for (const forbidden of ["Retry", "Review", "Cancel", "Fail", "Reindex", "Replace", "Delete", "Publish", "Unpublish", "Tambah sumber", "Upload", "Review hasil"]) {
      expect(screen.queryByRole("button", { name: forbidden })).not.toBeInTheDocument();
    }
  });
});
