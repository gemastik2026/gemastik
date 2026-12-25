import { describe, expect, it } from "vitest";
import { checkHttpHealth, type FetchLike } from "../../src/health/http-healthcheck";

const healthUrl = "http://127.0.0.1:4000/api/health";

describe("checkHttpHealth", () => {
  it("keluar dengan kode 0 ketika health endpoint sukses", async () => {
    const fetchImpl: FetchLike = (url) => {
      expect(url).toBe(healthUrl);
      return Promise.resolve(new Response('{"status":"ok"}', { status: 200 }));
    };

    const result = await checkHttpHealth(healthUrl, { fetchImpl });

    expect(result).toEqual({ exitCode: 0 });
  });

  it("keluar dengan kode 1 ketika health endpoint mengembalikan status non-2xx", async () => {
    const fetchImpl: FetchLike = () =>
      Promise.resolve(new Response('{"status":"degraded"}', { status: 503 }));

    const result = await checkHttpHealth(healthUrl, { fetchImpl });

    expect(result.exitCode).toBe(1);
    expect(result.message).toContain("HTTP 503");
  });

  it("keluar dengan kode 1 ketika request health endpoint gagal jaringan", async () => {
    const fetchImpl: FetchLike = () => Promise.reject(new Error("connect ECONNREFUSED"));

    const result = await checkHttpHealth(healthUrl, { fetchImpl });

    expect(result.exitCode).toBe(1);
    expect(result.message).toContain("connect ECONNREFUSED");
  });
});
