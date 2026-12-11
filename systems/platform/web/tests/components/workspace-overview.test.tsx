import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { WorkspaceOverview } from "@/components/admin/workspace-overview";
import type { WorkspaceOverviewViewModel } from "@/lib/workspace/overview";

function view(overrides: Partial<WorkspaceOverviewViewModel> = {}): WorkspaceOverviewViewModel {
  return {
    institutionName: "Dukcapil Bojonegoro",
    connectionCounts: { total: 3, healthy: 1, degraded: 1, unknown: 1 },
    knowledgeCounts: { total: 4, awaitingReview: 1, ready: 2, processing: 1, failed: 1 },
    links: {
      connections: "/workspace/dukcapil/mcp",
      addConnection: "/workspace/dukcapil/mcp?add=1",
      unhealthyConnections: "/workspace/dukcapil/mcp?health=unhealthy",
      knowledge: "/workspace/dukcapil/knowledge",
      addSource: "/workspace/dukcapil/knowledge?add=1",
      awaitingReview: "/workspace/dukcapil/knowledge?status=awaiting_review",
    },
    activity: [],
    ...overrides,
  };
}

describe("WorkspaceOverview", () => {
  it("shows exactly two work summaries for Integrasi MCP and Basis Pengetahuan", () => {
    render(<WorkspaceOverview view={view()} />);

    const mcpSummary = screen.getByTestId("workspace-mcp-summary");
    const knowledgeSummary = screen.getByTestId("workspace-knowledge-summary");
    expect(mcpSummary).toBeInTheDocument();
    expect(knowledgeSummary).toBeInTheDocument();
    expect(mcpSummary).toHaveClass("management-product-card");
    expect(knowledgeSummary).toHaveClass("management-product-card");
    expect(mcpSummary.closest("section")).toHaveClass("management-summary-grid");
    expect(screen.getByText("Integrasi MCP")).toBeInTheDocument();
    expect(screen.getByText("Basis Pengetahuan")).toBeInTheDocument();
    expect(screen.queryByTestId("summary-metric-card")).not.toBeInTheDocument();
  });

  it("links an unhealthy connection and an awaiting-review document to filtered lists", () => {
    render(<WorkspaceOverview view={view()} />);

    expect(screen.getByRole("link", { name: /Tinjau koneksi bermasalah/ })).toHaveAttribute(
      "href",
      "/workspace/dukcapil/mcp?health=unhealthy",
    );
    expect(screen.getByRole("link", { name: /Tinjau dokumen/ })).toHaveAttribute(
      "href",
      "/workspace/dukcapil/knowledge?status=awaiting_review",
    );
    expect(screen.getAllByText("Bermasalah").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Menunggu tinjauan").length).toBeGreaterThan(0);
    expect(screen.getByText("Gagal memproses")).toBeInTheDocument();
  });

  it("offers add actions when the institution has no data yet", () => {
    render(
      <WorkspaceOverview
        view={view({
          connectionCounts: { total: 0, healthy: 0, degraded: 0, unknown: 0 },
          knowledgeCounts: { total: 0, awaitingReview: 0, ready: 0, processing: 0, failed: 0 },
        })}
      />,
    );

    expect(screen.getByRole("link", { name: /Tambah koneksi/ })).toHaveAttribute(
      "href",
      "/workspace/dukcapil/mcp?add=1",
    );
    expect(screen.getByRole("link", { name: /Tambah sumber/ })).toHaveAttribute(
      "href",
      "/workspace/dukcapil/knowledge?add=1",
    );
  });

  it("keeps the activity section scoped to the loaded workspace", () => {
    render(
      <WorkspaceOverview
        view={view({
          activity: [
            {
              id: 1,
              action: "knowledge.reviewed",
              objectType: "knowledge_source",
              result: "success",
              createdAt: "2026-07-22T03:00:00.000Z",
            },
          ],
        })}
      />,
    );

    expect(screen.getByRole("heading", { name: "Aktivitas terbaru" })).toBeInTheDocument();
    expect(screen.queryByText(/Pemilik:/)).not.toBeInTheDocument();
  });
});
