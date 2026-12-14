import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { SkillCatalog } from "@/components/mcp/skill-catalog";

describe("SkillCatalog filtered empty state", () => {
  it("keeps the search controls usable when a filter matches no skill", () => {
    render(
      <SkillCatalog
        items={[]}
        catalogBasePath="/workspace/dukcapil/skills"
        connectionsBasePath="/workspace/dukcapil/mcp"
        pathname="/workspace/dukcapil/skills"
        searchValue="Izin Reklame"
        statusValue="active"
        pagination={{ page: 1, pageSize: 10, totalItems: 0, totalPages: 0 }}
      />,
    );

    expect(screen.getByRole("textbox", { name: "Cari Skill" })).toHaveValue("Izin Reklame");
    expect(screen.getByRole("button", { name: "Terapkan" })).toBeInTheDocument();
    expect(screen.getByText("Tidak ada Skill MCP yang ditemukan.")).toBeInTheDocument();
  });
});
