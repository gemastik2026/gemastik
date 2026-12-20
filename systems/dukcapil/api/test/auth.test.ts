import request from "supertest";
import { DataSource } from "typeorm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AdminUser } from "../src/database/entities";
import {
  ADMIN_ORIGIN,
  ADMIN_USERNAME,
  bodyOf,
  cookieHeaders,
  createTestApp,
  httpServer,
  login,
  signedToken,
  textOf,
  type TestApp,
} from "./helpers";

let context: TestApp;

beforeAll(async () => {
  context = await createTestApp();
});

afterAll(async () => {
  await context.close();
});

function server() {
  return httpServer(context.app);
}

function headerText(value: unknown): string {
  if (Array.isArray(value)) return value.map(textOf).join("; ");
  return typeof value === "string" ? value : "";
}

describe("Dukcapil admin authentication", () => {
  it("sets an HttpOnly cookie and resolves the current admin", async () => {
    const response = await login(context.app);
    expect(response.status).toBe(200);
    const rawText = headerText(response.headers["set-cookie"]);
    expect(rawText).toContain("HttpOnly");
    expect(rawText).toContain("SameSite=Strict");
    expect(rawText).toContain("access_token=");

    const setCookie = cookieHeaders(response.headers["set-cookie"]);
    const me = await request(server()).get("/api/auth/me").set("Cookie", setCookie);
    expect(me.status).toBe(200);
    expect(bodyOf(me)["username"]).toBe(ADMIN_USERNAME);
  });

  it("returns a generic failure without a cookie for a wrong password", async () => {
    const response = await login(context.app, "wrong");
    expect(response.status).toBe(401);
    expect(response.text).not.toContain("missing");
    expect(response.text).not.toContain("wrong");
    expect(response.headers["set-cookie"]).toBeUndefined();
  });

  it("rejects untrusted origins on credential mutations", async () => {
    const response = await request(server())
      .post("/api/auth/login")
      .set("Origin", "https://evil.example")
      .send({ username: "admin-test", password: "password-test-123" });
    expect(response.status).toBe(403);
    expect(bodyOf(response)["detail"]).toBe("Origin permintaan tidak diizinkan");
  });

  it("clears the cookie on logout", async () => {
    const agent = request.agent(server());
    const loggedIn = await agent
      .post("/api/auth/login")
      .set("Origin", ADMIN_ORIGIN)
      .send({ username: ADMIN_USERNAME, password: "password-test-123" });
    expect(loggedIn.status).toBe(200);
    expect((await agent.get("/api/auth/me")).status).toBe(200);
    const logout = await agent.post("/api/auth/logout").set("Origin", ADMIN_ORIGIN);
    expect(logout.status).toBe(200);
    expect((await agent.get("/api/auth/me")).status).toBe(401);
  });

  it("rejects expired, foreign-signed, and disabled sessions", async () => {
    const expired = signedToken(ADMIN_USERNAME, { expiresInSeconds: -60 });
    expect(
      (await request(server()).get("/api/auth/me").set("Cookie", `access_token=${expired}`)).status,
    ).toBe(401);

    const foreign = signedToken(ADMIN_USERNAME, { secret: "another-secret-that-is-long-enough" });
    expect(
      (await request(server()).get("/api/auth/me").set("Cookie", `access_token=${foreign}`)).status,
    ).toBe(401);

    const loggedIn = await login(context.app);
    const cookie = cookieHeaders(loggedIn.headers["set-cookie"]);
    const dataSource = context.app.get(DataSource);
    await dataSource
      .getRepository(AdminUser)
      .update({ username: ADMIN_USERNAME }, { isActive: false });
    expect((await request(server()).get("/api/auth/me").set("Cookie", cookie)).status).toBe(401);
    await dataSource
      .getRepository(AdminUser)
      .update({ username: ADMIN_USERNAME }, { isActive: true });
  });

  it("rate limits repeated login attempts from the same client", async () => {
    const app = await createTestApp();
    try {
      let lastStatus = 0;
      for (let index = 0; index < 12; index += 1) {
        const response = await request(httpServer(app.app))
          .post("/api/auth/login")
          .set("Origin", ADMIN_ORIGIN)
          .send({ username: "admin-test", password: "wrong-password" });
        lastStatus = response.status;
        if (index < 10) expect(response.status).toBe(401);
      }
      expect(lastStatus).toBe(429);
    } finally {
      await app.close();
    }
  });
});
