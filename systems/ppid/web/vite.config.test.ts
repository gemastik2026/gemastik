import { afterEach, describe, expect, it, vi } from "vitest";

describe("Vite development proxy", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("uses VITE_API_PROXY_TARGET when it is provided", async () => {
    vi.stubEnv("VITE_API_PROXY_TARGET", "http://ppid-api:8000");

    const { default: config } = await import("./vite.config");

    expect(config).toMatchObject({
      server: {
        proxy: {
          "/api": {
            target: "http://ppid-api:8000",
          },
        },
      },
    });
  });
});
