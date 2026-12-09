import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { AuditWorkspace } from "@/components/audit/audit-workspace";

const institutionId = "00000000-0000-4000-8000-000000000010";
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

describe("shared audit workspace", () => {
  it("renders the Platform owner filter, owner column, and owner label", () => {
    render(
      <AuditWorkspace
        scope="platform"
        filters={{ owner: institutionId }}
        ownerOptions={[{ value: institutionId, label: "PPID A" }]}
        events={[{ ...event, ownerLabel: "PPID A" }]}
        previousCursor={null}
        nextCursor={null}
        pathname="/platform/audit"
        current={{ owner: institutionId }}
      />,
    );

    expect(screen.getByLabelText("Pemilik aktivitas")).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "Pemilik" })).toBeInTheDocument();
    expect(screen.getAllByText("PPID A").length).toBeGreaterThanOrEqual(2);
  });

  it("does not render Platform owner controls for workspace audit", () => {
    render(
      <AuditWorkspace
        scope="workspace"
        filters={{}}
        events={[event]}
        previousCursor={null}
        nextCursor={null}
        pathname="/workspace/ppid/audit"
        current={{}}
      />,
    );

    expect(screen.queryByLabelText("Pemilik aktivitas")).not.toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: "Pemilik" })).not.toBeInTheDocument();
  });

  it("shows a human-readable owner chip and clears its cursor", () => {
    render(
      <AuditWorkspace
        scope="platform"
        filters={{ owner: institutionId }}
        ownerOptions={[{ value: institutionId, label: "PPID A" }]}
        events={[]}
        previousCursor={null}
        nextCursor={null}
        pathname="/platform/audit"
        current={{ owner: institutionId, cursor: "opaque-cursor" }}
      />,
    );

    expect(screen.getByText("Pemilik: PPID A")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Hapus filter Pemilik" })).toHaveAttribute(
      "href",
      "/platform/audit",
    );
  });

  it("keeps empty and filtered-empty states distinct", () => {
    const { unmount } = render(
      <AuditWorkspace
        scope="platform"
        filters={{}}
        ownerOptions={[]}
        events={[]}
        previousCursor={null}
        nextCursor={null}
        pathname="/platform/audit"
        current={{}}
      />,
    );
    expect(screen.getByText("Belum ada aktivitas")).toBeInTheDocument();
    unmount();

    render(
      <AuditWorkspace
        scope="platform"
        filters={{ owner: institutionId }}
        ownerOptions={[{ value: institutionId, label: "PPID A" }]}
        events={[]}
        previousCursor={null}
        nextCursor={null}
        pathname="/platform/audit"
        current={{ owner: institutionId }}
      />,
    );
    expect(screen.getByText("Tidak ada aktivitas yang cocok")).toBeInTheDocument();
  });
});
