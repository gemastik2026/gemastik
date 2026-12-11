import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const navigation = vi.hoisted(() => ({ pathname: "/workspace/dukcapil/mcp" }));
vi.mock("next/navigation", () => ({
  usePathname: () => navigation.pathname,
}));

import { McpTabs } from "@/components/mcp/mcp-tabs";

describe("McpTabs", () => {
  it("connects the connection list and skill catalogue under Integrasi MCP", () => {
    navigation.pathname = "/workspace/dukcapil/mcp";
    render(<McpTabs institutionSlug="dukcapil" />);

    expect(screen.getByRole("navigation", { name: "Navigasi Integrasi MCP" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Koneksi" })).toHaveAttribute(
      "href",
      "/workspace/dukcapil/mcp",
    );
    expect(screen.getByRole("link", { name: "Koneksi" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: "Koneksi" })).toHaveClass("management-tab--selected");
    expect(screen.getByRole("link", { name: "Katalog Skill" })).toHaveClass(
      "management-tab--default",
    );
    expect(screen.getByRole("link", { name: "Katalog Skill" })).toHaveAttribute(
      "href",
      "/workspace/dukcapil/skills",
    );
  });

  it("keeps the catalogue tab active on the legacy skill detail route", () => {
    navigation.pathname = "/workspace/dukcapil/skills/00000000-0000-4000-8000-000000000001";
    render(<McpTabs institutionSlug="dukcapil" />);

    expect(screen.getByRole("link", { name: "Katalog Skill" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(screen.getByRole("link", { name: "Koneksi" })).not.toHaveAttribute("aria-current");
  });
});
