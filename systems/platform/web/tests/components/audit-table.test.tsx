import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { AuditFilters } from "@/components/audit/audit-filters";
import { AuditTable } from "@/components/audit/audit-table";

const event = {
  id: 42,
  actorId: "00000000-0000-4000-8000-000000000010",
  actorName: "Admin PPID",
  actorEmail: "admin@example.go.id",
  action: "agent.updated",
  objectType: "agent",
  objectId: "agent-1",
  result: "success",
  createdAt: "2026-07-19T10:00:00.000Z",
  metadata: { status: "draft" },
};

describe("audit explorer", () => {
  it("encodes every filter and has one apply action", () => {
    render(
      <AuditFilters
        values={{
          actor: event.actorId,
          action: event.action,
          object: event.objectType,
          result: event.result,
          start: "2026-07-18",
          end: "2026-07-19",
        }}
      />,
    );
    expect(screen.getByLabelText("Aktor")).toHaveAttribute("name", "actor");
    for (const name of ["action", "object", "result", "start", "end"])
      expect(document.querySelector(`[name="${name}"]`)).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Terapkan filter" })).toHaveLength(1);
  });

  it("shows semantic desktop and mobile status labels", () => {
    render(<AuditTable events={[event]} />);
    expect(screen.getByRole("table", { name: "Audit aktivitas" })).toBeInTheDocument();
    expect(screen.getAllByText("Berhasil").length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText("Admin PPID")).toHaveLength(2);
    expect(screen.getAllByRole("button", { name: "Lihat metadata agent.updated" })).toHaveLength(2);
  });
});
