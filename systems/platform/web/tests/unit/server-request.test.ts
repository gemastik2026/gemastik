import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { headerValue, jsonResponse, mockFetch, requiredFetchCall } from "../helpers/http";

const mocks = vi.hoisted(() => ({
  cookies: vi.fn(),
  getAll: vi.fn(),
  set: vi.fn(),
  redirect: vi.fn((path: string): never => {
    throw new Error(`redirect:${path}`);
  }),
}));

vi.mock("next/headers", () => ({ cookies: mocks.cookies }));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));

import { apiServerFetch, apiServerRequest } from "@/lib/api/server-request";
import { login, logout } from "@/lib/auth/actions";

describe("server request helpers", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getAll.mockReturnValue([{ name: "session", value: "cookie-1" }]);
    mocks.cookies.mockResolvedValue({ getAll: mocks.getAll, set: mocks.set });
    vi.stubEnv("API_INTERNAL_URL", "http://api.internal");
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("performs a GET request without optional headers", async () => {
    const fetcher = mockFetch(() => Promise.resolve(jsonResponse({ status: "ok" })));
    vi.stubGlobal("fetch", fetcher);

    const response = await apiServerFetch("/api/health");

    expect(response.status).toBe(200);
    const [url, init] = requiredFetchCall(fetcher.mock.calls);
    expect(url).toBe("http://api.internal/api/health");
    expect(init.method).toBe("GET");
    expect(init.cache).toBe("no-store");
    expect(headerValue(init.headers, "accept")).toBe(
      "application/json, application/zip, application/octet-stream",
    );
    expect(headerValue(init.headers, "cookie")).toBe("session=cookie-1");
  });

  it("forwards cookies and merges custom headers on a GET request", async () => {
    const fetcher = mockFetch(() => Promise.resolve(jsonResponse({ items: [] })));
    vi.stubGlobal("fetch", fetcher);

    const result = await apiServerRequest("/api/items", {
      headers: { "x-request-id": "req-1" },
    });

    expect(result).toEqual({ status: 200, ok: true, data: { items: [] }, error: null });
    const [url, init] = requiredFetchCall(fetcher.mock.calls);
    expect(url).toBe("http://api.internal/api/items");
    expect(init.method).toBe("GET");
    expect(init.body).toBeNull();
    expect(headerValue(init.headers, "cookie")).toBe("session=cookie-1");
    expect(headerValue(init.headers, "x-request-id")).toBe("req-1");
  });

  it("completes login without optional request headers", async () => {
    const fetcher = mockFetch(() =>
      Promise.resolve(
        jsonResponse({
          user: {
            userId: "user-1",
            email: "admin@example.go.id",
            displayName: null,
            globalRole: "platform_admin",
            memberships: [],
          },
        }),
      ),
    );
    vi.stubGlobal("fetch", fetcher);

    const form = new FormData();
    form.set("email", "admin@example.go.id");
    form.set("password", "correct-password");

    await expect(login(form)).rejects.toThrow("redirect:/platform");
    const [url, init] = requiredFetchCall(fetcher.mock.calls);
    expect(url).toBe("http://api.internal/api/auth/login");
    expect(init.method).toBe("POST");
    expect(init.body).toBe(
      JSON.stringify({ email: "admin@example.go.id", password: "correct-password" }),
    );
    expect(headerValue(init.headers, "content-type")).toBe("application/json");
    expect(headerValue(init.headers, "cookie")).toBe("session=cookie-1");
  });

  it("completes logout without optional request headers", async () => {
    const fetcher = mockFetch(() => Promise.resolve(jsonResponse({ ok: true })));
    vi.stubGlobal("fetch", fetcher);

    await expect(logout()).rejects.toThrow("redirect:/login?logout=success");
    const [url, init] = requiredFetchCall(fetcher.mock.calls);
    expect(url).toBe("http://api.internal/api/auth/logout");
    expect(init.method).toBe("POST");
    expect(init.body).toBeNull();
    expect(headerValue(init.headers, "cookie")).toBe("session=cookie-1");
    expect(headerValue(init.headers, "content-type")).toBeNull();
  });

  it("sends FormData without forcing a JSON content type", async () => {
    const fetcher = mockFetch(() => Promise.resolve(jsonResponse({ ok: true })));
    vi.stubGlobal("fetch", fetcher);
    const form = new FormData();
    form.set("title", "Rapat koordinasi");

    const result = await apiServerRequest("/api/upload", {
      method: "POST",
      body: form,
      headers: { "x-upload-id": "upload-1" },
    });

    expect(result.ok).toBe(true);
    const [url, init] = requiredFetchCall(fetcher.mock.calls);
    expect(url).toBe("http://api.internal/api/upload");
    expect(init.method).toBe("POST");
    expect(init.body).toBe(form);
    expect(headerValue(init.headers, "content-type")).toBeNull();
    expect(headerValue(init.headers, "cookie")).toBe("session=cookie-1");
    expect(headerValue(init.headers, "x-upload-id")).toBe("upload-1");
  });

  it("can omit forwarded cookies while preserving custom headers", async () => {
    const fetcher = mockFetch(() => Promise.resolve(jsonResponse({ ok: true })));
    vi.stubGlobal("fetch", fetcher);

    await apiServerRequest("/api/custom", {
      forwardCookies: false,
      headers: { "x-custom": "value" },
    });

    const [, init] = requiredFetchCall(fetcher.mock.calls);
    expect(headerValue(init.headers, "cookie")).toBeNull();
    expect(headerValue(init.headers, "x-custom")).toBe("value");
  });
});
