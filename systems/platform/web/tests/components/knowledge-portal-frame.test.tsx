import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { KnowledgePortalFrame } from "@/components/knowledge/knowledge-portal-frame";

describe("KnowledgePortalFrame", () => {
  it("removes global Knowledge wording and renders the route-family navigation", () => {
    render(
      <KnowledgePortalFrame
        context={{
          portal: "platform",
          basePath: "/platform/knowledge",
          apiBasePath: "/api/platform/knowledge",
        }}
      >
        <div>Isi Knowledge</div>
      </KnowledgePortalFrame>,
    );

    expect(screen.queryByText("KNOWLEDGE GLOBAL")).not.toBeInTheDocument();
    expect(screen.queryByText("Basis pengetahuan global untuk semua Agent dan instansi.")).not.toBeInTheDocument();
    expect(screen.getByRole("navigation", { name: "Navigasi Knowledge" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Knowledge Items" })).toHaveAttribute("href", "/platform/knowledge");
    expect(screen.getByRole("link", { name: "Scrape Jobs" })).toHaveAttribute("href", "/platform/knowledge/web-scraping");
    expect(screen.getByText("Isi Knowledge")).toBeInTheDocument();
  });
});
