import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";

export type EvaluationCallbackClaims = {
  purpose: "skill_evaluation_callback";
  sessionId: string;
  institutionId: string;
  agentId: string;
  skillId: string;
  sourceRevisionId: string;
  workspaceKey: string;
  audience: "skill-evaluation-callback";
  expiresAt: number;
};

export function mintEvaluationCallbackToken(
  claims: Omit<EvaluationCallbackClaims, "purpose" | "audience">,
  secret: string,
): string {
  const payload = Buffer.from(
    JSON.stringify({
      ...claims,
      purpose: "skill_evaluation_callback",
      audience: "skill-evaluation-callback",
    }),
  ).toString("base64url");
  const sig = createHmac("sha256", secret).update(payload).digest("hex");
  return `${payload}.${sig}`;
}

export function verifyEvaluationCallbackToken(
  token: string,
  secret: string,
): EvaluationCallbackClaims {
  const dot = token.lastIndexOf(".");
  if (dot === -1) throw new Error("INVALID_TOKEN_FORMAT");
  const payload = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expected = createHmac("sha256", secret).update(payload).digest("hex");
  if (
    sig.length !== expected.length ||
    !timingSafeEqual(Buffer.from(sig), Buffer.from(expected))
  ) {
    throw new Error("CALLBACK_TOKEN_INVALID");
  }
  const decoded = JSON.parse(Buffer.from(payload, "base64url").toString());
  if (decoded.audience !== "skill-evaluation-callback")
    throw new Error("CALLBACK_TOKEN_WRONG_AUDIENCE");
  if (Date.now() > decoded.expiresAt)
    throw new Error("CALLBACK_TOKEN_EXPIRED");
  return decoded;
}
