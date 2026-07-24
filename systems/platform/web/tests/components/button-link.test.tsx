import { render, screen } from "@testing-library/react";
import Link from "next/link";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Button } from "@/components/ui/button";

describe("Button rendered as a link", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("supports a custom anchor without a native-button warning", () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);

    render(
      <Button render={<Link href="/workspace/test" />}>
        Buka workspace
      </Button>,
    );

    expect(screen.getByRole("button", { name: "Buka workspace" })).toHaveAttribute("href", "/workspace/test");
    expect(consoleError).not.toHaveBeenCalledWith(
      expect.stringContaining("expected a native <button>"),
    );
  });
});
