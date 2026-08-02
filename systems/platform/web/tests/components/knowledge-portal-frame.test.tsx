import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { KnowledgePortalFrame } from "@/components/knowledge/knowledge-portal-frame";

describe("KnowledgePortalFrame", () => {
  it("renders the global knowledge overline and Indonesian supporting copy", () => {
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

    expect(screen.getByText("KNOWLEDGE GLOBAL")).toHaveClass("text-xs", "font-semibold", "uppercase", "tracking-[0.18em]");
    expect(screen.getByText("Basis pengetahuan global untuk semua Agent dan instansi.")).toHaveClass("text-base", "leading-6", "text-foreground");
    expect(screen.queryByText("Perubahan published berlaku untuk semua Agent dan instansi.")).not.toBeInTheDocument();
  });
});
