import { render, screen } from "@testing-library/react";

import { describe, expect, it } from "vitest";

describe("Vitest React harness", () => {
  it("provides jsdom and jest-dom matchers", () => {
    render(<div>Harness ready</div>);

    expect(screen.getByText("Harness ready")).toBeInTheDocument();
  });
});
