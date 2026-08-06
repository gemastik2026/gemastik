import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { SidebarInset } from "@/components/ui/sidebar";

describe("SidebarInset", () => {
  it("allows the desktop flex item to shrink beside the sidebar", () => {
    const { getByRole } = render(
      <SidebarInset aria-label="Management content">Content</SidebarInset>,
    );

    expect(getByRole("main")).toHaveClass("min-w-0");
  });
});
