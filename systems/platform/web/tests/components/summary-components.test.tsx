import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { PlugZap } from "lucide-react";
import { RecentActivity } from "@/components/admin/recent-activity";
import { SummaryMetricCard } from "@/components/admin/summary-metric-card";

describe("summary components", () => {
  it("renders shared metric values and an em dash for unavailable counts", () => {
    render(
      <SummaryMetricCard
        title="MCP"
        icon={PlugZap}
        values={[
          ["Sehat", 2],
          ["Tidak pasti", null],
        ]}
      />,
    );

    expect(screen.getByText("Sehat")).toBeInTheDocument();
    expect(screen.getByText("2")).toBeInTheDocument();
    expect(screen.getByText("—")).toBeInTheDocument();
  });

  it("renders owner labels for Platform activity", () => {
    render(
      <RecentActivity
        showOwner
        activity={{
          status: "loaded",
          items: [
            {
              id: 1,
              action: "knowledge.published",
              objectType: "knowledge_source",
              result: "success",
              createdAt: "2026-08-12T07:13:57.000Z",
              ownerLabel: "PPID",
            },
          ],
        }}
      />,
    );

    expect(screen.getByText("Pemilik: PPID")).toBeInTheDocument();
    expect(screen.getByText(/12 Agu 2026/)).toBeInTheDocument();
  });

  it("renders a distinct empty state", () => {
    render(<RecentActivity activity={{ status: "loaded", items: [] }} />);

    expect(screen.getByText("Belum ada aktivitas terbaru.")).toBeInTheDocument();
    expect(screen.queryByText("Aktivitas terbaru tidak dapat dimuat.")).not.toBeInTheDocument();
  });

  it("does not render an owner label for workspace activity", () => {
    render(
      <RecentActivity
        activity={{
          status: "loaded",
          items: [
            {
              id: 2,
              action: "agent.updated",
              objectType: "agent",
              result: "success",
              createdAt: "2026-08-12T07:13:57.000Z",
              ownerLabel: "PPID",
            },
          ],
        }}
      />,
    );

    expect(screen.queryByText("Pemilik: PPID")).not.toBeInTheDocument();
  });

  it("renders unavailable activity separately from empty activity", () => {
    render(<RecentActivity activity={{ status: "unavailable" }} />);

    expect(screen.getByText("Aktivitas terbaru tidak dapat dimuat.")).toBeInTheDocument();
    expect(screen.queryByText("Belum ada aktivitas terbaru.")).not.toBeInTheDocument();
  });
});
