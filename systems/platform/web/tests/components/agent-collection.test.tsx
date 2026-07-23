import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { AgentCollection } from "@/components/agents/agent-collection";

const item = {
  id: "00000000-0000-4000-8000-000000000201",
  name: "Agent PPID",
  description: "Melayani informasi publik.",
  status: "published" as const,
  activeVersionNumber: 3,
  updatedAt: "2026-07-22T03:00:00.000Z",
};

describe("AgentCollection", () => {
  it("renders equivalent desktop and mobile data with one editor destination", () => {
    render(<AgentCollection institutionSlug="ppid" items={[item]} />);
    expect(screen.getAllByText("Agent PPID")).toHaveLength(2);
    expect(screen.getAllByText("Versi aktif 3")).toHaveLength(2);
    expect(screen.getAllByRole("link", { name: "Buka Agent PPID" })).toHaveLength(2);
    for (const link of screen.getAllByRole("link", { name: "Buka Agent PPID" })) {
      expect(link).toHaveAttribute("href", `/workspace/ppid/agent/${item.id}`);
    }
  });
});
