import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ToolTable } from "@/components/mcp/tool-table";
import type { McpConnectionTool } from "@/lib/mcp/types";

const tool: McpConnectionTool = {
  id: "00000000-0000-4000-8000-000000000501",
  name: "fixture.status",
  qualifiedName: "dukcapil/00000000-0000-4000-8000-000000000502/fixture.status",
  description: "Status contoh dari server A.",
  inputSchema: { type: "object", properties: { query: { type: "string" } } },
  capabilityMetadata: null,
  discoveryRevision: 1,
  active: true,
};

describe("ToolTable active switch", () => {
  it("exposes an accessible name that identifies the tool being toggled", async () => {
    const user = userEvent.setup();
    const onSetActive = vi.fn().mockResolvedValue(undefined);
    render(
      <ToolTable
        tools={[tool]}
        connectionId="00000000-0000-4000-8000-000000000502"
        onSetActive={onSetActive}
        onTest={vi.fn()}
      />,
    );

    const toggle = screen.getByRole("switch", { name: "Aktifkan fixture.status" });
    expect(toggle).toBeChecked();
    await user.click(toggle);
    expect(onSetActive).toHaveBeenCalledWith(tool.id, false);
  });
});
