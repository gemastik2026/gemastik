import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { McpReferencePanel } from "@/components/skill-studio/mcp-reference-panel";
import type { McpReferenceConnection } from "@/lib/skills/mcp-reference";

function createConnections(): McpReferenceConnection[] {
  return [
    {
      id: "c1",
      name: "PPID Database",
      health: "healthy",
      owner: {
        ownerScope: "platform",
        institutionId: null,
        institutionSlug: null,
        institutionName: null,
        institutionStatus: null,
      },
      tools: [
        {
          id: "t1",
          name: "search_ppid",
          description: "Search PPID records by keyword",
          inputSchema: {
            type: "object",
            properties: { query: { type: "string" } },
            required: ["query"],
          },
        },
        {
          id: "t2",
          name: "get_ppid_detail",
          description: "Get PPID detail by ID",
          inputSchema: {
            type: "object",
            properties: { id: { type: "string" } },
            required: ["id"],
          },
        },
      ],
    },
    {
      id: "c2",
      name: "Reference DB",
      health: "unhealthy",
      owner: {
        ownerScope: "institution",
        institutionId: "00000000-0000-4000-8000-000000000001",
        institutionSlug: "ppid-kota",
        institutionName: "PPID Kota",
        institutionStatus: "inactive",
      },
      tools: [],
    },
  ];
}

async function expandAccordion() {
  const triggers = screen.getAllByRole("button", { expanded: false });
  const user = userEvent.setup();
  for (const trigger of triggers) {
    if (trigger.getAttribute("data-slot") === "accordion-trigger") {
      await user.click(trigger);
    }
  }
}

describe("McpReferencePanel", () => {
  it("shows connection name and health badge", () => {
    render(
      <McpReferencePanel
        initialConnections={createConnections()}
        onRefresh={vi.fn()}
      />,
    );

    expect(screen.getByText("PPID Database")).toBeInTheDocument();
    expect(screen.getByText("Reference DB")).toBeInTheDocument();
    expect(screen.getByText("Sehat")).toBeInTheDocument();
    expect(screen.getByText("Bermasalah")).toBeInTheDocument();
    expect(screen.getByText("Platform")).toBeInTheDocument();
    expect(screen.getByText("PPID Kota · Tidak aktif")).toBeInTheDocument();
  });

  it("shows only active tools with name, description, input schema", async () => {
    render(
      <McpReferencePanel
        initialConnections={createConnections()}
        onRefresh={vi.fn()}
      />,
    );

    await expandAccordion();

    expect(screen.getByText("search_ppid")).toBeInTheDocument();
    expect(screen.getByText("Search PPID records by keyword")).toBeInTheDocument();
    expect(screen.getByText("get_ppid_detail")).toBeInTheDocument();
    expect(screen.getByText("Get PPID detail by ID")).toBeInTheDocument();

    expect(screen.getByText(/query/)).toBeInTheDocument();
  });

  it("has no checkbox, mapping control, credential, or Test Call", () => {
    render(
      <McpReferencePanel
        initialConnections={createConnections()}
        onRefresh={vi.fn()}
      />,
    );

    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
    expect(screen.queryByText(/simpan/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/kredensial/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/test/i)).not.toBeInTheDocument();
  });

  it("renders panel header on desktop and mobile", () => {
    render(
      <McpReferencePanel
        initialConnections={[]}
        onRefresh={vi.fn()}
        error={null}
      />,
    );

    const headers = screen.getAllByText("Referensi MCP");
    expect(headers.length).toBeGreaterThanOrEqual(1);
  });

  it("shows retry button when error is provided", async () => {
    const onRefresh = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();

    render(
      <McpReferencePanel
        initialConnections={[]}
        onRefresh={onRefresh}
        error="Gagal memuat referensi MCP."
      />,
    );

    expect(screen.getByText("Gagal memuat referensi MCP.")).toBeInTheDocument();
    const retryButton = screen.getByRole("button", { name: /coba lagi/i });
    expect(retryButton).toBeInTheDocument();

    await user.click(retryButton);
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });
});
