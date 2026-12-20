import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { createAccessToken } from "../src/auth/security";
import { AdminUserEntity } from "../src/applications/admin-user.entity";
import {
  ADMIN,
  ORIGIN,
  bodyOf,
  closeTestApp,
  createTestApp,
  login,
  type TestContext,
} from "./helpers";

describe("DPMPTSP admin authentication", () => {
  let context: TestContext;

  beforeEach(async () => {
    context = await createTestApp();
  });

  afterEach(async () => {
    await closeTestApp(context);
  });

  it("sets an HttpOnly access_token cookie and returns the admin", async () => {
    const response = await login(context.agent);
    expect(response.status).toBe(200);
    expect(response.headers["set-cookie"]).toEqual([expect.stringContaining("HttpOnly")]);
    const me = await context.agent.get("/api/auth/me");
    expect(me.status).toBe(200);
    const meBody = z.object({ id: z.string(), username: z.string() }).strict().parse(me.body);
    expect(meBody.username).toBe(ADMIN.username);
  });

  it("uses a generic error for wrong credentials and does not set a cookie", async () => {
    const response = await context.agent
      .post("/api/auth/login")
      .set(ORIGIN)
      .send({ username: "missing", password: "wrong" });
    expect(response.status).toBe(401);
    expect(response.body).toEqual({ detail: "Username atau password salah" });
    expect(response.text).not.toContain("missing");
    expect(response.headers["set-cookie"]).toBeUndefined();
  });

  it("rejects login and logout from an untrusted origin", async () => {
    const response = await context.agent
      .post("/api/auth/login")
      .set("Origin", "https://evil.example")
      .send(ADMIN);
    expect(response.status).toBe(403);
    expect(bodyOf(response)["detail"]).toBe("Origin permintaan tidak diizinkan");
  });

  it("clears the cookie on logout", async () => {
    expect((await login(context.agent)).status).toBe(200);
    expect((await context.agent.post("/api/auth/logout").set(ORIGIN)).status).toBe(200);
    expect((await context.agent.get("/api/auth/me")).status).toBe(401);
  });

  it("rejects expired tokens and disabled accounts", async () => {
    const expired = createAccessToken(
      ADMIN.username,
      "test-session-secret-that-is-long-enough-32",
      -1,
    );
    const expiredResponse = await context.agent
      .get("/api/auth/me")
      .set("Cookie", `access_token=${expired}`);
    expect(expiredResponse.status).toBe(401);

    expect((await login(context.agent)).status).toBe(200);
    await context.dataSource
      .getRepository(AdminUserEntity)
      .update({ username: ADMIN.username }, { isActive: false });
    expect((await context.agent.get("/api/auth/me")).status).toBe(401);
  });

  it("limits repeated login attempts per client", async () => {
    const limited = await createTestApp({ DPMPTSP_LOGIN_RATE_LIMIT_PER_MINUTE: "2" });
    try {
      for (let index = 0; index < 2; index += 1) {
        const response = await limited.agent
          .post("/api/auth/login")
          .set(ORIGIN)
          .send({ username: "missing", password: "wrong" });
        expect(response.status).toBe(401);
      }
      const blocked = await limited.agent
        .post("/api/auth/login")
        .set(ORIGIN)
        .send({ username: "missing", password: "wrong" });
      expect(blocked.status).toBe(429);
      expect(bodyOf(blocked)["detail"]).toBe("Terlalu banyak percobaan login");
    } finally {
      await closeTestApp(limited);
    }
  });
});
