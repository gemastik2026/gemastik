import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { SESSION_TTL_MS, sessionExpiry } from "@/lib/gov-agent/session";

it("uses a sliding 24-hour session lifetime", () => {
  expect(SESSION_TTL_MS).toBe(86_400_000);
  expect(sessionExpiry(new Date("2026-07-25T00:00:00.000Z")))
    .toBe("2026-07-26T00:00:00.000Z");
});

it("atomically resumes one active conversation per binding", () => {
  const sql = readFileSync(
    "supabase/migrations/20260725130000_usable_gov_agent_sessions.sql",
    "utf8",
  ).toLowerCase();
  expect(sql).toContain("pg_advisory_xact_lock");
  expect(sql).toContain("resume_or_create_agent_conversation");
  expect(sql).toContain("expires_at = now() + interval '24 hours'");
  expect(sql).toContain("session_status");
  expect(sql).toContain("begin_agent_turn");
  expect(sql).toContain("idempotency_conflict");
  expect(sql).toContain("request_agent_conversation_cleanup");
});

it("qualifies session function columns to avoid PL/pgSQL ambiguity", () => {
  const sql = readFileSync(
    "supabase/migrations/20260727000200_qualify_conversation_rpc_columns.sql",
    "utf8",
  ).toLowerCase();

  expect(sql).toContain("conversation.binding_hash = touch_agent_session.binding_hash");
  expect(sql).toContain(
    "conversation.binding_hash =\n      request_agent_conversation_cleanup.binding_hash",
  );
});
