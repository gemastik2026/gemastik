import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  mintEvaluationCallbackToken,
  verifyEvaluationCallbackToken,
  type EvaluationCallbackClaims,
} from "@/lib/skill-evaluations/callback-token";

const testSecret = Buffer.alloc(32, 0xab).toString("hex");
const testClaims = {
  sessionId: "a0000000-0000-0000-0000-000000000001",
  institutionId: "b0000000-0000-0000-0000-000000000002",
  agentId: "c0000000-0000-0000-0000-000000000003",
  skillId: "d0000000-0000-0000-0000-000000000004",
  sourceRevisionId: "e0000000-0000-0000-0000-000000000005",
  workspaceKey: "test-workspace-key",
  expiresAt: Date.now() + 3600_000,
};

describe("EvaluationCallbackToken", () => {
  it("mints a token that can be verified", () => {
    const token = mintEvaluationCallbackToken(testClaims, testSecret);
    const decoded = verifyEvaluationCallbackToken(token, testSecret);
    expect(decoded.sessionId).toBe(testClaims.sessionId);
    expect(decoded.institutionId).toBe(testClaims.institutionId);
    expect(decoded.agentId).toBe(testClaims.agentId);
    expect(decoded.skillId).toBe(testClaims.skillId);
    expect(decoded.sourceRevisionId).toBe(testClaims.sourceRevisionId);
    expect(decoded.workspaceKey).toBe(testClaims.workspaceKey);
    expect(decoded.purpose).toBe("skill_evaluation_callback");
    expect(decoded.audience).toBe("skill-evaluation-callback");
  });

  it("rejects token with invalid signature", () => {
    const token = mintEvaluationCallbackToken(testClaims, testSecret);
    const parts = token.split(".");
    const tampered = parts[0] + "." + "deadbeef";
    expect(() => verifyEvaluationCallbackToken(tampered, testSecret))
      .toThrow("CALLBACK_TOKEN_INVALID");
  });

  it("rejects token with wrong signing secret", () => {
    const token = mintEvaluationCallbackToken(testClaims, testSecret);
    const wrongSecret = Buffer.alloc(32, 0xcd).toString("hex");
    expect(() => verifyEvaluationCallbackToken(token, wrongSecret))
      .toThrow("CALLBACK_TOKEN_INVALID");
  });

  it("rejects expired token", () => {
    const expired = mintEvaluationCallbackToken(
      { ...testClaims, expiresAt: Date.now() - 1000 },
      testSecret,
    );
    expect(() => verifyEvaluationCallbackToken(expired, testSecret))
      .toThrow("CALLBACK_TOKEN_EXPIRED");
  });

  it("rejects token with wrong audience", () => {
    const claims = { ...testClaims, audience: "wrong-audience" as const };
    const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
    const sig = createHmac("sha256", testSecret).update(payload).digest("hex");
    const forged = `${payload}.${sig}`;
    expect(() => verifyEvaluationCallbackToken(forged, testSecret))
      .toThrow("CALLBACK_TOKEN_WRONG_AUDIENCE");
  });

  it("rejects malformed token format", () => {
    expect(() => verifyEvaluationCallbackToken("no-dot-separator", testSecret))
      .toThrow("INVALID_TOKEN_FORMAT");
  });
});
