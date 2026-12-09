import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";

import { GET } from "@/app/(auth)/auth/confirm/route";

const invitationToken = "invitation-token-1234567890";
const resetToken = "password-reset-token-1234567890";

describe("NestJS auth confirmation links", () => {
  it("routes an invitation token to the update-password form", async () => {
    const response = await GET(new NextRequest(
      `http://localhost:3000/auth/confirm?next=/update-password&invitation=${invitationToken}`,
    ));

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(
      `http://localhost:3000/update-password?invitation=${invitationToken}`,
    );
  });

  it("routes a password-reset token to the update-password form", async () => {
    const response = await GET(new NextRequest(
      `http://localhost:3000/auth/confirm?token=${resetToken}`,
    ));

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(
      `http://localhost:3000/update-password?token=${resetToken}`,
    );
  });

  it("rejects a missing or invalid link", async () => {
    const response = await GET(new NextRequest(
      "http://localhost:3000/auth/confirm?next=/update-password",
    ));

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(
      "http://localhost:3000/login?error=invalid-link",
    );
  });
});
