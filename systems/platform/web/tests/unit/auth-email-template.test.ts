import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  verifyOtp: vi.fn(),
}));

vi.mock("@/lib/supabase/server", () => ({
  createServerSupabase: async () => ({
    auth: { verifyOtp: mocks.verifyOtp },
  }),
}));

import { GET } from "@/app/(auth)/auth/confirm/route";

const invitationId = "00000000-0000-4000-8000-000000000011";

function readProjectFile(path: string) {
  return readFileSync(resolve(process.cwd(), path), "utf8");
}

function renderTemplate(
  templateName: "invite" | "recovery",
  values: { redirectTo: string; tokenHash: string },
) {
  return readProjectFile(`supabase/templates/${templateName}.html`)
    .replaceAll("{{ .RedirectTo }}", values.redirectTo)
    .replaceAll("{{ .TokenHash }}", values.tokenHash);
}

function firstHref(html: string) {
  const match = html.match(/href="([^"]+)"/);
  if (!match) throw new Error("Auth email template must contain an href.");
  return match[1].replaceAll("&amp;", "&");
}

describe("Supabase SSR auth email templates", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.verifyOtp.mockResolvedValue({ error: null });
  });

  it("activates both version-controlled templates in local config", () => {
    const config = readProjectFile("supabase/config.toml");

    expect(config).toContain(
      `[auth.email.template.invite]\nsubject = "Undangan administrator Gov-Agent"\ncontent_path = "./supabase/templates/invite.html"`,
    );
    expect(config).toContain(
      `[auth.email.template.recovery]\nsubject = "Atur ulang password Gov-Agent"\ncontent_path = "./supabase/templates/recovery.html"`,
    );
  });

  it("hands an invitation token hash to the server callback and preserves its invitation id", async () => {
    const html = renderTemplate("invite", {
      redirectTo:
        `http://localhost:3000/auth/confirm?next=/update-password&invitation=${invitationId}`,
      tokenHash: "invite-token-hash",
    });
    const href = firstHref(html);

    expect(html).not.toContain("{{ .ConfirmationURL }}");
    expect(href).not.toContain("#");

    const response = await GET(new NextRequest(href));

    expect(mocks.verifyOtp).toHaveBeenCalledWith({
      token_hash: "invite-token-hash",
      type: "invite",
    });
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(
      `http://localhost:3000/update-password?invitation=${invitationId}`,
    );
  });

  it("hands a recovery token hash to the same server callback", async () => {
    const html = renderTemplate("recovery", {
      redirectTo: "http://localhost:3000/auth/confirm?next=/update-password",
      tokenHash: "recovery-token-hash",
    });
    const href = firstHref(html);

    expect(html).not.toContain("{{ .ConfirmationURL }}");
    expect(href).not.toContain("#");

    const response = await GET(new NextRequest(href));

    expect(mocks.verifyOtp).toHaveBeenCalledWith({
      token_hash: "recovery-token-hash",
      type: "recovery",
    });
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(
      "http://localhost:3000/update-password",
    );
  });
});
