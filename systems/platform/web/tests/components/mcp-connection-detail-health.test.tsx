import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ConnectionDetailSections } from "@/components/mcp/connection-detail-sections";

const base = {
  endpoint: "http://host.docker.internal:9102/mcp",
  authType: "none",
  credentialStored: false,
  status: "unhealthy" as const,
  healthMetadata: {
    status: "unhealthy",
    checkedAt: "2026-12-14T14:00:00.000Z",
    code: "MCP_UNAVAILABLE",
  },
  publication: {
    isPublished: true,
    publishedRevision: 5,
    publishedAt: "2026-12-14T13:00:00.000Z",
    publishedBy: "Admin",
    pendingRevision: false,
  },
  counts: { tools: 1, activeTools: 1, skills: 1, activeSkills: 1 },
};

describe("ConnectionDetailSections health reason", () => {
  it("explains an unhealthy connection from the recorded failure code", () => {
    render(<ConnectionDetailSections connection={base} />);
    expect(screen.getByText("Server MCP tidak dapat dihubungi.")).toBeInTheDocument();
    expect(screen.getByText(/Terbit pada revisi 5/)).toBeInTheDocument();
  });

  it("falls back to the recorded error message", () => {
    render(
      <ConnectionDetailSections
        connection={{ ...base, healthMetadata: { error: "koneksi ditolak" } }}
      />,
    );
    expect(screen.getByText("koneksi ditolak")).toBeInTheDocument();
  });

  it("explains an unreachable MCP client negotiation failure", () => {
    render(
      <ConnectionDetailSections
        connection={{ ...base, healthMetadata: { code: "ERA_NEGOTIATION_FAILED" } }}
      />,
    );
    expect(
      screen.getByText("Server MCP tidak dapat dihubungi atau negosiasi protokol gagal."),
    ).toBeInTheDocument();
  });
});
