import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const navigation = vi.hoisted(() => ({ pathname: "/platform/knowledge" }));
vi.mock("next/navigation", () => ({
  usePathname: () => navigation.pathname,
}));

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
    expect(
      screen.queryByText("Basis pengetahuan global untuk semua Agent dan instansi."),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("navigation", { name: "Navigasi Knowledge" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Knowledge Items" })).toHaveAttribute(
      "href",
      "/platform/knowledge",
    );
    expect(screen.getByRole("link", { name: "Scrape Jobs" })).toHaveAttribute(
      "href",
      "/platform/knowledge/web-scraping",
    );
    expect(screen.getByText("Isi Knowledge")).toBeInTheDocument();
  });

  it("activates Scrape Jobs on descendant routes", () => {
    navigation.pathname = "/platform/knowledge/web-scraping/jobs/job-1";

    render(
      <KnowledgePortalFrame
        context={{
          portal: "platform",
          basePath: "/platform/knowledge",
          apiBasePath: "/api/platform/knowledge",
        }}
      >
        <div>Isi Scrape Jobs</div>
      </KnowledgePortalFrame>,
    );

    expect(screen.getByRole("link", { name: "Knowledge Items" })).not.toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(screen.getByRole("link", { name: "Scrape Jobs" })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });
});
