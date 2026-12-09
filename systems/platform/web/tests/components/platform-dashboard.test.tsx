import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { PlatformDashboard } from "@/components/platform/platform-dashboard";
import type { PlatformDashboardData } from "@/lib/platform/dashboard";

const fixture: PlatformDashboardData = {
  institutions: { total: 5, active: 3, inactive: 2 },
  skills: { total: 8, published: 6 },
  knowledge: { total: 11, serving: 9 },
  mcp: { total: 4, healthy: 3, attention: 1 },
  activity: {
    status: "loaded",
    items: [
      {
        id: 1,
        action: "knowledge.published",
        objectType: "knowledge_source",
        result: "success",
        createdAt: "2026-08-12T07:13:57.000Z",
        ownerLabel: "PPID A",
      },
    ],
  },
  generatedAt: "2026-08-12T10:00:00.000Z",
};

describe("PlatformDashboard", () => {
  it("uses shared summary cards and the owner-aware activity feed", () => {
    render(<PlatformDashboard data={fixture} />);

    expect(screen.getAllByTestId("summary-metric-card")).toHaveLength(4);
    expect(screen.getByRole("heading", { name: "Aktivitas terbaru" })).toBeInTheDocument();
    expect(screen.getByText("Pemilik: PPID A")).toBeInTheDocument();
    expect(screen.queryByText("Pusat kendali Platform")).not.toBeInTheDocument();
  });
});
