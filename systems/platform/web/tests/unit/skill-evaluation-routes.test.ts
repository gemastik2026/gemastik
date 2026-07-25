import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { evaluationAuditMetadata } from "@/lib/skill-evaluations/audit";

vi.mock("server-only", () => ({}));

const SESSION_ID = "00000000-0000-4000-8000-000000000001";
const AGENT_ID = "00000000-0000-4000-8000-000000000002";
const SKILL_REVISION_ID = "00000000-0000-4000-8000-000000000003";
const INSTITUTION_ID = "00000000-0000-4000-8000-000000000004";

const mockMembership = {
  institutionId: INSTITUTION_ID,
  institutionSlug: "test-workspace",
  institutionName: "Test Workspace",
  institutionStatus: "active" as const,
  membershipStatus: "active" as const,
  role: "institution_admin" as const,
};

const mockActor = {
  id: "00000000-0000-4000-8000-000000000010",
  email: "admin@test.go.id",
  displayName: "Admin",
  globalRole: null,
  disabled: false,
  memberships: [mockMembership],
};

vi.mock("@/lib/auth/access", () => ({
  requireInstitutionAdmin: vi.fn().mockResolvedValue({
    actor: mockActor,
    membership: mockMembership,
  }),
}));

vi.mock("@/lib/audit/service", () => ({
  appendAuditEvent: vi.fn(),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabase: vi.fn(() => ({
    from: vi.fn(() => ({
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      order: vi.fn().mockResolvedValue({ data: [], error: null }),
      insert: vi.fn().mockResolvedValue({ error: null }),
    })),
  })),
}));

const mockFactory = vi.hoisted(() => {
  const client = { create: vi.fn(), command: vi.fn(), uploadInput: vi.fn(), confirm: vi.fn(), delete: vi.fn(), eventsRaw: vi.fn() };
  return { client, Ctor: function() { return client; } };
});

vi.mock("@/lib/skill-evaluations/client", () => ({
  SkillEvaluatorClient: mockFactory.Ctor,
}));

vi.mock("@/lib/skill-evaluations/callback-token", () => ({
  mintEvaluationCallbackToken: vi.fn(() => "mock-callback-token"),
}));

function sseResponse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream({
      start(controller) {
        for (const chunk of chunks) {
          controller.enqueue(encoder.encode(chunk));
        }
        controller.close();
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
}

function makeClient() {
  return {
    create: vi.fn(),
    command: vi.fn(),
    uploadInput: vi.fn(),
    confirm: vi.fn(),
    delete: vi.fn(),
    eventsRaw: vi.fn(),
  } as unknown as import("@/lib/skill-evaluations/client").SkillEvaluatorClient;
}

describe("evaluationAuditMetadata", () => {
  it("drops all non-allowed keys including evaluation content", () => {
    expect(evaluationAuditMetadata({
      sessionId: SESSION_ID,
      agentId: AGENT_ID,
      sourceRevisionId: SKILL_REVISION_ID,
      toolName: "ppid.submit",
      decision: "approve",
      prompt: "secret",
      output: "secret",
      score: 1,
      arguments: { nik: "x" },
    } as never)).toEqual({
      sessionId: SESSION_ID,
      agentId: AGENT_ID,
      sourceRevisionId: SKILL_REVISION_ID,
      toolName: "ppid.submit",
      decision: "approve",
    });
  });

  it("omits absent optional keys", () => {
    expect(evaluationAuditMetadata({
      sessionId: SESSION_ID,
      agentId: AGENT_ID,
    })).toEqual({
      sessionId: SESSION_ID,
      agentId: AGENT_ID,
    });
  });
});

describe("eventsRoute", () => {
  it("proxies SSE bytes without parsing or persistence", async () => {
    const { eventsRoute } = await import(
      "@/app/api/workspaces/[institutionSlug]/skill-evaluations/[sessionId]/events/route"
    );
    const expectedBody = "id: 4\nevent: evaluation\ndata: {\"eventId\":4}\n\n";
    const upstream = sseResponse([expectedBody]);
    const request = new NextRequest(
      "http://localhost/api/workspaces/test/skill-evaluations/sid/events",
      { headers: { "last-event-id": "3" } },
    );
    const response = await eventsRoute(request, upstream);
    expect(response.headers.get("content-type")).toBe("text/event-stream");
    expect(response.headers.get("cache-control")).toBe("no-store, no-transform");
    expect(await response.text()).toBe(expectedBody);
  });
});

describe("POST", () => {
  it("creates a session via the client", async () => {
    const { POST } = await import(
      "@/app/api/workspaces/[institutionSlug]/skill-evaluations/route"
    );
    mockFactory.client.create.mockResolvedValue({
      sessionId: SESSION_ID,
      apiVersion: "1",
      status: "created",
    });

    const request = new NextRequest(
      "http://localhost/api/workspaces/test/skill-evaluations",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          institutionId: INSTITUTION_ID,
          agentId: AGENT_ID,
          skillRevisionId: SKILL_REVISION_ID,
        }),
      },
    );

    const response = await POST(
      request,
      { params: Promise.resolve({ institutionSlug: "test-workspace" }) },
    );

    const body = await response.json();
    expect(response.status).toBe(201);
    expect(body.sessionId).toBe(SESSION_ID);
  });

  it("rejects institution mismatch", async () => {
    const { POST } = await import(
      "@/app/api/workspaces/[institutionSlug]/skill-evaluations/route"
    );
    const client = makeClient();

    const request = new NextRequest(
      "http://localhost/api/workspaces/test/skill-evaluations",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          institutionId: "00000000-0000-4000-8000-000000009999",
          agentId: AGENT_ID,
          skillRevisionId: SKILL_REVISION_ID,
        }),
      },
    );

    const response = await POST(
      request,
      { params: Promise.resolve({ institutionSlug: "test-workspace" }) },
    );

    expect(response.status).toBe(403);
    expect((await response.json()).error).toBe("INSTITUTION_MISMATCH");
  });
});

describe("commandRoute", () => {
  it("sends a command via the client", async () => {
    const { commandRoute } = await import(
      "@/app/api/workspaces/[institutionSlug]/skill-evaluations/[sessionId]/commands/route"
    );
    const client = makeClient();
    vi.mocked(client.command).mockResolvedValue({
      type: "accepted",
      commandId: SESSION_ID,
    });

    const request = new NextRequest(
      `http://localhost/api/workspaces/test/skill-evaluations/${SESSION_ID}/commands`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ intent: "cancel" }),
      },
    );

    const response = await commandRoute(
      request,
      { institutionSlug: "test-workspace", sessionId: SESSION_ID },
      { client, institutionId: INSTITUTION_ID },
    );

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.type).toBe("accepted");
  });

  it("rejects invalid session ID", async () => {
    const { commandRoute } = await import(
      "@/app/api/workspaces/[institutionSlug]/skill-evaluations/[sessionId]/commands/route"
    );
    const client = makeClient();

    const request = new NextRequest(
      "http://localhost/api/workspaces/test/skill-evaluations/not-a-uuid/commands",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ intent: "cancel" }),
      },
    );

    const response = await commandRoute(
      request,
      { institutionSlug: "test-workspace", sessionId: "not-a-uuid" },
      { client, institutionId: INSTITUTION_ID },
    );

    expect(response.status).toBe(400);
    expect((await response.json()).error).toBe("INVALID_SESSION_ID");
  });
});
