import { describe, it, expect } from "vitest";

describe("GET /api/health", () => {
  it("returns { status: 'ok' }", async () => {
    const { GET } = await import("../../app/api/health/route");
    const response = GET();
    const body = await response.json();
    expect(body).toEqual({ status: "ok" });
  });
});
