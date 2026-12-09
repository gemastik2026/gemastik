import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { WorkspaceOverview } from "@/components/admin/workspace-overview";

describe("WorkspaceOverview", () => {
  it("omits the Agent count card while keeping operational status cards", () => {
    render(
      <WorkspaceOverview
        view={{
          institutionName: "PPID",
          mode: "operational",
          progress: { completed: 3, total: 3 },
          nextAction: null,
          blockers: [],
          skillCounts: { published: 1, unpublished: 0, archived: 0 },
          knowledgeCounts: { ready: 1, processing: 0, failed: 0 },
          connectionCounts: { healthy: 1, degraded: 0, unknown: 0 },
          activity: [],
        }}
      />,
    );

    expect(screen.getAllByTestId("summary-metric-card")).toHaveLength(3);
    expect(
      screen.queryByText("Agent", { selector: '[data-slot="card-title"]' }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByText("Knowledge", { selector: '[data-slot="card-title"]' }),
    ).toBeInTheDocument();
    expect(screen.getByText("Skill", { selector: '[data-slot="card-title"]' })).toBeInTheDocument();

    const statusGroups = screen.getAllByRole("region", { name: "Ringkasan status" });
    expect(statusGroups).toHaveLength(1);
    expect(statusGroups[0]).toHaveClass("xl:grid-cols-3");
    expect(statusGroups[0].querySelectorAll('[data-slot="card"]')).toHaveLength(3);
    expect(screen.getByRole("heading", { name: "Aktivitas terbaru" })).toBeInTheDocument();
    expect(screen.queryByText("Pemilik: PPID")).not.toBeInTheDocument();
  });
});
