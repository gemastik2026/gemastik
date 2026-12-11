import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  KnowledgeItemCollection,
  type KnowledgeCollectionItemView,
} from "@/components/knowledge/knowledge-item-collection";

const platformOwner = {
  ownerScope: "platform" as const,
  institutionId: null,
  institutionSlug: null,
  institutionName: null,
  institutionStatus: null,
};

function item(overrides: Partial<KnowledgeCollectionItemView> = {}): KnowledgeCollectionItemView {
  return {
    id: "source-1",
    title: "Panduan layanan",
    kind: "web",
    status: "ready",
    updatedAt: "2026-08-02T00:00:00Z",
    ...overrides,
  };
}

describe("KnowledgeItemCollection", () => {
  it("renders titles, types, and status badges with updated times and workspace links", () => {
    render(
      <KnowledgeItemCollection
        institutionSlug="acme"
        items={[
          item({
            id: "a",
            title: "Laporan",
            kind: "file",
            status: "ready",
            updatedAt: "2026-08-01T10:00:00Z",
          }),
          item({
            id: "b",
            title: "Halaman web",
            kind: "web",
            status: "awaiting_review",
            updatedAt: "2026-08-02T10:00:00Z",
          }),
        ]}
      />,
    );

    expect(screen.getAllByRole("link", { name: "Laporan" })[0]).toHaveAttribute(
      "href",
      "/workspace/acme/knowledge/a",
    );
    expect(screen.getAllByRole("link", { name: "Halaman web" })[0]).toHaveAttribute(
      "href",
      "/workspace/acme/knowledge/b",
    );
    expect(screen.getAllByText("Siap").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Menunggu tinjauan").length).toBeGreaterThan(0);
    expect(screen.getAllByText("File").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Web").length).toBeGreaterThan(0);
  });

  it("renders Platform and institution owner labels on a platform collection", () => {
    render(
      <KnowledgeItemCollection
        routeContext={{
          portal: "platform",
          basePath: "/platform/knowledge",
          apiBasePath: "/api/platform/knowledge",
        }}
        items={[
          item({ id: "a", title: "Sumber Platform", status: "ready", owner: platformOwner }),
          item({
            id: "b",
            title: "Sumber Instansi",
            status: "ready",
            owner: {
              ownerScope: "institution",
              institutionId: "00000000-0000-4000-8000-000000000001",
              institutionSlug: "kota",
              institutionName: "PPID Kota",
              institutionStatus: "inactive",
            },
          }),
        ]}
      />,
    );

    expect(screen.getAllByRole("link", { name: "Sumber Platform" })[0]).toHaveAttribute(
      "href",
      "/platform/knowledge/a",
    );
    expect(screen.getAllByText("Platform").length).toBeGreaterThan(0);
    expect(screen.getAllByText("PPID Kota · Tidak aktif").length).toBeGreaterThan(0);
  });

  it("omits the owner column when no item carries an owner", () => {
    render(<KnowledgeItemCollection institutionSlug="acme" items={[item()]} />);
    expect(screen.queryByRole("columnheader", { name: "Pemilik" })).not.toBeInTheDocument();
  });

  it("never renders lifecycle or intake controls on an item row", () => {
    render(<KnowledgeItemCollection institutionSlug="acme" items={[item()]} />);
    for (const forbidden of [
      "Retry",
      "Review",
      "Cancel",
      "Fail",
      "Reindex",
      "Replace",
      "Delete",
      "Publish",
      "Unpublish",
      "Tambah sumber",
      "Upload",
      "Review hasil",
    ]) {
      expect(screen.queryByRole("button", { name: forbidden })).not.toBeInTheDocument();
    }
  });
});
