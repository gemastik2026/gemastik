import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ConnectionTable } from "@/components/mcp/connection-table";
import type { McpConnectionListItem } from "@/lib/mcp/types";

describe("ConnectionTable", () => {
  it("keeps the management action as a native link", () => {
    const connection: McpConnectionListItem = {
      id: "00000000-0000-4000-8000-000000000101",
      name: "PPID",
      endpoint: "https://mcp.example.test/mcp",
      authType: "none",
      status: "unknown",
      discoveryRevision: 0,
      lastCheckedAt: null,
      owner: {
        ownerScope: "institution",
        institutionId: "00000000-0000-4000-8000-000000000102",
        institutionSlug: "dinas-kominfo",
        institutionName: "Dinas Kominfo",
        institutionStatus: "active",
      },
    };
    render(<ConnectionTable basePath="/workspace/dinas-kominfo/mcp" connections={[connection]} />);

    expect(screen.getByRole("link", { name: "Kelola" })).toHaveAttribute(
      "href",
      "/workspace/dinas-kominfo/mcp/00000000-0000-4000-8000-000000000101",
    );
    expect(screen.queryByRole("button", { name: "Kelola" })).not.toBeInTheDocument();
  });
});
