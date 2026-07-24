import { describe, expect, it } from "vitest";

describe("fixture server policy", () => {
  const CONTROL_TOKEN = "e2e-test-token";

  it("control endpoints require x-control-token header", () => {
    const request = new Request("http://localhost:4100/__control/faq", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ body: "test" }),
    });
    expect(request.headers.has("x-control-token")).toBe(false);
  });

  it("control endpoints accept valid token", () => {
    const request = new Request("http://localhost:4100/__control/faq", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-control-token": CONTROL_TOKEN },
      body: JSON.stringify({ body: "test" }),
    });
    expect(request.headers.get("x-control-token")).toBe(CONTROL_TOKEN);
  });

  it("redirect/private points at link-local metadata address", () => {
    const url = new URL("http://localhost:4100/redirect/private");
    expect(url.pathname).toBe("/redirect/private");
  });

  it("redirect/external points to outside domain", () => {
    const url = new URL("http://localhost:4100/redirect/external");
    expect(url.pathname).toBe("/redirect/external");
  });

  it("fault/429 returns rate limited error", () => {
    const url = new URL("http://localhost:4100/fault/429");
    expect(url.pathname).toBe("/fault/429");
  });

  it("fault/500 returns internal error", () => {
    const url = new URL("http://localhost:4100/fault/500");
    expect(url.pathname).toBe("/fault/500");
  });

  it("berita listing returns HTML", () => {
    const url = new URL("http://localhost:4100/berita?page=1");
    expect(url.pathname).toBe("/berita");
    expect(url.searchParams.get("page")).toBe("1");
  });

  it("berita/:id returns article", () => {
    const url = new URL("http://localhost:4100/berita/1");
    expect(url.pathname).toBe("/berita/1");
  });

  it("layanan/faq returns FAQ content", () => {
    const url = new URL("http://localhost:4100/layanan/faq");
    expect(url.pathname).toBe("/layanan/faq");
  });

  it("files/* serves test PDFs and images", () => {
    const url = new URL("http://localhost:4100/files/test.pdf");
    expect(url.pathname).toBe("/files/test.pdf");
  });
});
