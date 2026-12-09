import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  ConnectionDetailSections,
  ConnectionEditSection,
} from "@/components/mcp/connection-detail-sections";

const connection = {
  endpoint: "http://ppid-mcp-server:8001/mcp",
  authType: "bearer_token",
  credentialStored: true,
  status: "healthy",
  healthMetadata: null,
  name: "PPID Adapter",
  referenceAdapter: true,
};

describe("MCP connection detail density", () => {
  it("uses compact cards for connection details and editing", () => {
    render(
      <>
        <ConnectionDetailSections connection={connection} />
        <ConnectionEditSection>
          <div>Form koneksi</div>
        </ConnectionEditSection>
      </>,
    );

    expect(screen.getByText("Detail koneksi").closest("[data-slot=card]")).toHaveAttribute(
      "data-size",
      "sm",
    );
    expect(screen.getByText("Edit koneksi").closest("[data-slot=card]")).toHaveAttribute(
      "data-size",
      "sm",
    );
  });
});
