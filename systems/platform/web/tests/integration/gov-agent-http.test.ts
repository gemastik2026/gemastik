import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminClient, integrationEnabled } from "./helpers/supabase";
import { GovAgentRepositoryImpl } from "@/lib/gov-agent/repository";
import { GovAgentServiceImpl } from "@/lib/gov-agent/service";
import {
  getBindingCookie,
  setBindingCookie,
  clearBindingCookie,
  checkOrigin,
  getClientIp,
  parseRequestBody,
} from "@/lib/gov-agent/http";
import { NextRequest, NextResponse } from "next/server";

const suite = integrationEnabled ? describe : describe.skip;
const suffix = crypto.randomUUID().replace(/-/g, "").slice(0, 8);

suite("Gov-Agent HTTP integration", () => {
  if (!integrationEnabled) {
    it("skipped - SUPABASE_TEST_TARGET_CONFIRMED not set", () => {});
    return;
  }

  const admin = adminClient();
  let institutionId: string;
  let agentId: string;
  let agentVersionId: string;

  beforeAll(async () => {
    const userId = crypto.randomUUID();
    await admin.from("profiles").upsert({
      id: userId,
      email: `http-test-${suffix}@example.invalid`,
    });

    const { data: inst } = await admin
      .from("institutions")
      .insert({
        name: `HTTP-Test-${suffix}`,
        slug: `http-test-${suffix}`,
        created_by: userId,
      })
      .select("id")
      .single();
    institutionId = inst!.id;

    await admin.from("institution_members").insert({
      institution_id: institutionId,
      user_id: userId,
      role: "institution_admin",
      status: "active",
    });

    const { data: agent } = await admin
      .from("agents")
      .insert({
        institution_id: institutionId,
        name: `HTTP-Test-${suffix}`,
        created_by: userId,
        updated_by: userId,
      })
      .select("id")
      .single();
    agentId = agent!.id;

    const { data: version } = await admin
      .from("agent_versions")
      .insert({
        agent_id: agentId,
        institution_id: institutionId,
        version_number: 1,
        published_by: userId,
        snapshot: {},
      })
      .select("id")
      .single();
    agentVersionId = version!.id;
  });

  afterAll(async () => {
    await admin.from("institutions").delete().eq("id", institutionId);
  });

  it("setBindingCookie and getBindingCookie round-trip through response", () => {
    const res = NextResponse.json({});
    const hash = setBindingCookie(res);

    const setCookie = res.cookies.get("__Host-gov-agent");
    expect(setCookie).toBeDefined();
    expect(setCookie!.value.length).toBeGreaterThan(0);
    expect(setCookie!.httpOnly).toBe(true);
    expect(setCookie!.secure).toBe(true);
    expect(setCookie!.sameSite).toBe("lax");
    expect(hash).toMatch(/^[a-f0-9]{64}$/);
  });

  it("getBindingCookie extracts hash from request cookie", () => {
    const req = new NextRequest("http://localhost", {
      headers: {
        cookie: "__Host-gov-agent=integration-test-token",
      },
    });
    const hash = getBindingCookie(req);
    expect(hash).toMatch(/^[a-f0-9]{64}$/);
  });

  it("clearBindingCookie clears the cookie", () => {
    const res = NextResponse.json({});
    res.cookies.set("__Host-gov-agent", "something");
    clearBindingCookie(res);
    const cookie = res.cookies.get("__Host-gov-agent");
    expect(cookie!.value).toBe("");
  });

  it("checkOrigin allows matching origin and rejects mismatched", () => {
    const matchReq = new NextRequest("http://localhost", {
      headers: { origin: "http://localhost:3000" },
    });

    if (process.env.APP_URL?.startsWith("http://localhost:3000")) {
      expect(() => checkOrigin(matchReq)).not.toThrow();
    }

    const badReq = new NextRequest("http://localhost", {
      headers: { origin: "https://evil.com" },
    });
    expect(() => checkOrigin(badReq)).toThrow("ORIGIN_REJECTED");
  });

  it("getClientIp reads from trusted header", () => {
    const req = new NextRequest("http://localhost", {
      headers: { "x-real-ip": "10.0.0.1" },
    });
    const ip = getClientIp(req);
    expect(ip).toBe("10.0.0.1");
  });

  it("parseRequestBody parses valid JSON", async () => {
    const req = new NextRequest("http://localhost", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ test: true }),
    });
    await expect(parseRequestBody(req)).resolves.toEqual({ test: true });
  });

  it("parseRequestBody rejects oversized bodies", async () => {
    const large = "x".repeat(16385);
    const req = new NextRequest("http://localhost", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ data: large }),
    });
    await expect(parseRequestBody(req)).rejects.toThrow("REQUEST_TOO_LARGE");
  });

  it("service creates and retrieves a conversation", async () => {
    const repo = new GovAgentRepositoryImpl(admin);
    const svc = new GovAgentServiceImpl(repo);
    const bindingHash = crypto.randomUUID();

    const created = await svc.createConversation(bindingHash);
    expect(created.conversationId).toBeTruthy();
    expect(created.version).toBe(0);
    expect(created.state).toBe("routing");

    const loaded = await svc.getConversation(
      created.conversationId,
      bindingHash,
    );
    expect(loaded.conversationId).toBe(created.conversationId);
    expect(loaded.version).toBe(0);

    await svc.deleteConversation(created.conversationId, bindingHash);
  });
});
