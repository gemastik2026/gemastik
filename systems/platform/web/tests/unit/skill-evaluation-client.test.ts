import { describe, expect, it, vi } from "vitest";
import { SkillEvaluatorClient } from "@/lib/skill-evaluations/client";

const testConfig = () => ({
  baseUrl: "http://evaluator:9631",
  token: "t".repeat(40),
  signingSecret: Buffer.alloc(32, 7).toString("base64"),
  timeoutMs: 15_000,
});

const testWorkspaceKey = "a".repeat(64);
const testSessionId = "00000000-0000-4000-8000-000000000001";
const testInstitutionId = "00000000-0000-4000-8000-000000000002";
const testAgentId = "00000000-0000-4000-8000-000000000003";
const testSkillRevisionId = "00000000-0000-4000-8000-000000000004";
const testConfirmationId = "00000000-0000-4000-8000-000000000005";

describe("SkillEvaluatorClient", () => {
  it("generates signature headers on create request", async () => {
    const fetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          sessionId: testSessionId,
          apiVersion: "1",
          status: "created",
        }),
        { status: 201, headers: { "content-type": "application/json" } },
      ),
    );
    const client = new SkillEvaluatorClient(testConfig(), fetch);
    const result = await client.create(testWorkspaceKey, {
      institutionId: testInstitutionId,
      agentId: testAgentId,
      skillRevisionId: testSkillRevisionId,
      callbackUrl: "https://platform/callback",
    });
    const [, init] = fetch.mock.calls[0];
    expect(init.headers["X-Gemastik-Signature"]).toMatch(/^v1=[a-f0-9]{64}$/);
    expect(init.headers["X-Gemastik-Correlation-Id"]).toBeDefined();
    expect(init.headers["X-Gemastik-Nonce"]).toBeDefined();
    expect(init.headers["X-Gemastik-Timestamp"]).toBeDefined();
    expect(init.headers["X-Gemastik-Workspace-Key"]).toBe(testWorkspaceKey);
    expect(result.sessionId).toBe(testSessionId);
    expect(result.status).toBe("created");
  });

  it("parses response with Zod schema for session created", async () => {
    const fetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          sessionId: testSessionId,
          apiVersion: "1",
          status: "created",
        }),
        { status: 201, headers: { "content-type": "application/json" } },
      ),
    );
    const client = new SkillEvaluatorClient(testConfig(), fetch);
    const result = await client.create(testWorkspaceKey, {
      institutionId: testInstitutionId,
      agentId: testAgentId,
      skillRevisionId: testSkillRevisionId,
      callbackUrl: "https://platform/callback",
    });
    expect(result.sessionId).toBe(testSessionId);
    expect(result.apiVersion).toBe("1");
  });

  it("parses error responses correctly", async () => {
    const fetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({ code: "EVALUATION_SCOPE", message: "Skill outside scope" }),
        { status: 400, headers: { "content-type": "application/json" } },
      ),
    );
    const client = new SkillEvaluatorClient(testConfig(), fetch);
    await expect(
      client.create(testWorkspaceKey, {
        institutionId: testInstitutionId,
        agentId: testAgentId,
        skillRevisionId: testSkillRevisionId,
        callbackUrl: "https://platform/callback",
      }),
    ).rejects.toThrow("EVALUATION_SCOPE");
  });

  it("times out via AbortSignal", async () => {
    const fetch = vi.fn().mockImplementation(
      () =>
        new Promise((resolve) =>
          setTimeout(() => resolve(new Response("{}", { status: 201 })), 200),
        ),
    );
    const client = new SkillEvaluatorClient(
      { ...testConfig(), timeoutMs: 10 },
      fetch,
    );
    await expect(
      client.create(testWorkspaceKey, {
        institutionId: testInstitutionId,
        agentId: testAgentId,
        skillRevisionId: testSkillRevisionId,
        callbackUrl: "https://platform/callback",
      }),
    ).rejects.toThrow();
  });

  it("returns parsed command response on sendCommand", async () => {
    const fetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({ type: "accepted", commandId: testSessionId }),
        {
          status: 202,
          headers: { "content-type": "application/json" },
        },
      ),
    );
    const client = new SkillEvaluatorClient(testConfig(), fetch);
    const result = await client.command(
      testWorkspaceKey,
      testSessionId,
      { intent: "generate_eval_set" },
    );
    expect(result.type).toBe("accepted");
  });

  it("streams events from events endpoint", async () => {
    const ndjson = [
      `{"type":"session_state","eventId":1,"sessionId":"${testSessionId}","occurredAt":"2026-07-25T00:00:00Z","state":"created"}`,
      `{"type":"run_progress","eventId":2,"sessionId":"${testSessionId}","occurredAt":"2026-07-25T00:00:01Z","progress":50}`,
      `{"type":"error","eventId":3,"sessionId":"${testSessionId}","occurredAt":"2026-07-25T00:00:02Z","code":"TEST","message":"test"}`,
    ].join("\n") + "\n";
    const fetch = vi.fn().mockResolvedValue(
      new Response(ndjson, {
        status: 200,
        headers: { "content-type": "application/x-ndjson" },
      }),
    );
    const client = new SkillEvaluatorClient(testConfig(), fetch);
    const events: unknown[] = [];
    for await (const event of client.events(testWorkspaceKey, testSessionId)) {
      events.push(event);
    }
    expect(events).toHaveLength(3);
    expect((events[0] as { type: string }).type).toBe("session_state");
  });

  it("sends confirm and delete requests", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(null, {
          status: 202,
          headers: { "content-type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(null, {
          status: 204,
        }),
      );
    const client = new SkillEvaluatorClient(testConfig(), fetch);
    await client.confirm(
      testWorkspaceKey,
      testSessionId,
      testConfirmationId,
      true,
    );
    expect(fetch).toHaveBeenCalledTimes(1);
    await client.delete(testWorkspaceKey, testSessionId);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("uploads input file as multipart", async () => {
    const fetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          inputId: "00000000-0000-4000-8000-000000000006",
          filename: "test.pdf",
          byteSize: 100,
        }),
        { status: 202, headers: { "content-type": "application/json" } },
      ),
    );
    const client = new SkillEvaluatorClient(testConfig(), fetch);
    const result = await client.uploadInput(
      testWorkspaceKey,
      testSessionId,
      "test.pdf",
      new Uint8Array([0x25, 0x50, 0x44, 0x46]),
    );
    expect(result.inputId).toBe("00000000-0000-4000-8000-000000000006");
    const [, init] = fetch.mock.calls[0];
    expect(init.headers["content-type"]).toContain("multipart/form-data");
  });
});
