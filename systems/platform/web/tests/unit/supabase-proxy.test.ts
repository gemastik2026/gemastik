import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { createServerClientMock, getClaimsMock } = vi.hoisted(() => ({
  createServerClientMock: vi.fn(),
  getClaimsMock: vi.fn(),
}));

vi.mock("@supabase/ssr", () => ({
  createServerClient: createServerClientMock,
}));

vi.mock("@/lib/env", () => ({
  publicEnv: () => ({
    NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "test-key",
  }),
}));

import { updateSession } from "@/lib/supabase/proxy";

describe("Supabase proxy authentication", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    createServerClientMock.mockReturnValue({
      auth: { getClaims: getClaimsMock },
    });
  });

  it("redirects an unauthenticated protected request before rendering a Server Component", async () => {
    getClaimsMock.mockResolvedValue({ data: null, error: new Error("missing session") });

    const response = await updateSession(
      new NextRequest("http://localhost:3000/workspace/ppid/skills"),
    );

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("http://localhost:3000/login");
  });

  it("allows an authenticated protected request to continue", async () => {
    getClaimsMock.mockResolvedValue({
      data: { claims: { sub: "00000000-0000-4000-8000-000000000001" } },
      error: null,
    });

    const response = await updateSession(
      new NextRequest("http://localhost:3000/workspace/ppid/skills"),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("location")).toBeNull();
  });
});
