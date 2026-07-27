import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ConnectionTable } from "@/components/mcp/connection-table";

describe("ConnectionTable", () => {
  it("keeps the management action as a native link", () => {
    render(<ConnectionTable basePath="/workspace/dinas-kominfo/mcp" connections={[{
      id: "00000000-0000-4000-8000-000000000101",
      name: "PPID",
      endpoint: "https://mcp.example.test/mcp",
      authType: "none",
      status: "unknown",
      discoveryRevision: 0,
      lastCheckedAt: null,
    }]} />);

    expect(screen.getByRole("link", { name: "Kelola" })).toHaveAttribute(
      "href",
      "/workspace/dinas-kominfo/mcp/00000000-0000-4000-8000-000000000101",
    );
    expect(screen.queryByRole("button", { name: "Kelola" })).not.toBeInTheDocument();
  });
});
