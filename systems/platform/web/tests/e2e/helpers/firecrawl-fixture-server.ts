import http from "node:http";
import fs from "node:fs";
import path from "node:path";

const PORT = Number(process.env.FIRECRAWL_FIXTURE_PORT ?? "4100");
const CONTROL_TOKEN = process.env.FIRECRAWL_FIXTURE_CONTROL_TOKEN ?? "e2e-test-token";

const ARTICLES = [
  {
    id: "1",
    title: "Pemerintah Luncurkan Program Baru",
    date: "2026-07-20",
    body: "<p>Pemerintah meluncurkan program baru untuk meningkatkan layanan publik.</p>",
  },
  {
    id: "2",
    title: "PPID Tetapkan Standar Layanan 2026",
    date: "2026-07-19",
    body: "<p>PPID menetapkan standar layanan informasi publik tahun 2026.</p>",
  },
  {
    id: "3",
    title: "Transformasi Digital Desa",
    date: "2026-07-18",
    body: "<p>Program transformasi digital desa mencapai 500 desa.</p>",
  },
];

let faqBody = "<p>A: Layanan informasi publik tersedia di kantor PPID setempat.</p>";

let currentFaultMode: "none" | "http_500" | "hang" = "none";

// Deterministic per-path state for retryable-failure-then-success journeys.
const retryOncePaths = new Set<string>();
const failOnceCounts = new Map<string, number>();

function authorize(req: http.IncomingMessage): boolean {
  return req.headers["x-control-token"] === CONTROL_TOKEN;
}

function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    let body = "";
    req.on("data", (chunk: Buffer) => (body += chunk.toString()));
    req.on("end", () => {
      try {
        resolve(JSON.parse(body || "{}") as Record<string, unknown>);
      } catch {
        resolve({});
      }
    });
  });
}

function sendJson(res: http.ServerResponse, status: number, data: unknown) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(data));
}

function sendHtml(res: http.ServerResponse, status: number, html: string) {
  res.writeHead(status, { "Content-Type": "text/html; charset=utf-8" });
  res.end(html);
}

function sendBytes(res: http.ServerResponse, status: number, data: Buffer, contentType: string) {
  res.writeHead(status, { "Content-Type": contentType, "Content-Length": data.length.toString() });
  res.end(data);
}

function e2eMarker(pathname: string): string | null {
  const match = pathname.match(
    /^\/e2e\/([a-z0-9-]{8,128})\/(?:scrape|batch-a|batch-b|map|crawl|crawl-child|javascript|all-formats|paged|mixed-bad|fail-once)$/i,
  );
  return match?.[1] ?? null;
}

function markerPage(marker: string, operation: string, extra = "") {
  return `<html><body><article><h1>E2E ${operation}</h1><p>MARKER:${marker}:${operation}</p>${extra}</article></body></html>`;
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
  const pathname = url.pathname;
  const method = req.method ?? "GET";

  if (currentFaultMode === "http_500") {
    currentFaultMode = "none";
    sendJson(res, 500, { error: "internal error" });
    return;
  }
  if (currentFaultMode === "hang") {
    return;
  }
  currentFaultMode = "none";

  if (method === "POST" && pathname === "/__control/faq") {
    if (!authorize(req)) {
      sendJson(res, 403, { error: "forbidden" });
      return;
    }
    let body = "";
    req.on("data", (chunk: Buffer) => (body += chunk.toString()));
    req.on("end", () => {
      try {
        const parsed = JSON.parse(body);
        faqBody = parsed.body ?? faqBody;
        sendJson(res, 200, { ok: true, version: faqBody.length });
      } catch {
        sendJson(res, 400, { error: "invalid" });
      }
    });
    return;
  }

  if (method === "POST" && pathname === "/__control/article") {
    if (!authorize(req)) {
      sendJson(res, 403, { error: "forbidden" });
      return;
    }
    let body = "";
    req.on("data", (chunk: Buffer) => (body += chunk.toString()));
    req.on("end", () => {
      try {
        const parsed = JSON.parse(body);
        const newId = String(ARTICLES.length + 1);
        ARTICLES.push({
          id: newId,
          title: parsed.title ?? `Article ${newId}`,
          date: parsed.date ?? "2026-07-21",
          body: parsed.body ?? "<p>New article.</p>",
        });
        sendJson(res, 200, { ok: true, id: newId });
      } catch {
        sendJson(res, 400, { error: "invalid" });
      }
    });
    return;
  }

  if (method === "POST" && pathname === "/__control/retry-once") {
    if (!authorize(req)) {
      sendJson(res, 403, { error: "forbidden" });
      return;
    }
    void readJsonBody(req).then((parsed) => {
      if (typeof parsed.path !== "string" || !parsed.path.startsWith("/")) {
        sendJson(res, 400, { error: "path required" });
        return;
      }
      retryOncePaths.add(parsed.path);
      failOnceCounts.set(parsed.path, 0);
      sendJson(res, 200, { ok: true, path: parsed.path });
    });
    return;
  }

  if (method === "POST" && pathname === "/__control/reset") {
    if (!authorize(req)) {
      sendJson(res, 403, { error: "forbidden" });
      return;
    }
    retryOncePaths.clear();
    failOnceCounts.clear();
    currentFaultMode = "none";
    sendJson(res, 200, { ok: true });
    return;
  }

  if (retryOncePaths.has(pathname)) {
    retryOncePaths.delete(pathname);
    sendJson(res, 500, { error: "retryable fixture failure" });
    return;
  }

  const marker = e2eMarker(pathname);
  if (marker) {
    const operation = pathname.split("/").at(-1)!;
    if (operation === "map") {
      const base = `/e2e/${marker}`;
      sendHtml(
        res,
        200,
        markerPage(
          marker,
          "map",
          `<a href="${base}/batch-a">Batch A</a><a href="${base}/batch-b">Batch B</a>`,
        ),
      );
      return;
    }
    if (operation === "all-formats") {
      sendHtml(
        res,
        200,
        `<!doctype html>
<html><body>
<h1>All formats ${marker}</h1>
<p>Pemerintah merilis kebijakan baru. <a href="/e2e/${marker}/sibling">Sibling</a></p>
<img src="/e2e/${marker}/image.png" alt="Illustrasi">
<table><thead><tr><th>Kode</th><th>Nama</th></tr></thead><tbody><tr><td>1</td><td>Kebijakan</td></tr></tbody></table>
</body></html>`,
      );
      return;
    }
    if (operation === "paged") {
      const page = Number(url.searchParams.get("page") ?? "1");
      if (page > 3) {
        sendHtml(res, 404, "<html><body><h1>Not Found</h1></body></html>");
        return;
      }
      const nextHref =
        page + 1 <= 3
          ? `<a href="/e2e/${marker}/paged?page=${page + 1}">Next page ${page + 1}</a>`
          : "";
      sendHtml(
        res,
        200,
        `<html><body><h1>Paged ${marker} page ${page}</h1><p>Page content ${page}</p>${nextHref}</body></html>`,
      );
      return;
    }
    if (operation === "mixed-bad") {
      sendJson(res, 500, { error: "retryable upstream failure" });
      return;
    }
    if (operation === "fail-once") {
      const key = pathname;
      const attempts = failOnceCounts.get(key) ?? 0;
      failOnceCounts.set(key, attempts + 1);
      if (attempts === 0) {
        sendJson(res, 500, { error: "first attempt failed" });
        return;
      }
      sendHtml(res, 200, markerPage(marker, "fail-once", "<p>Recovered after retry.</p>"));
      return;
    }
    if (operation === "crawl") {
      const badLink = marker.includes("mixed")
        ? `<a href="/e2e/${marker}/mixed-bad">Mixed bad</a>`
        : "";
      sendHtml(
        res,
        200,
        markerPage(
          marker,
          "crawl",
          `<a href="/e2e/${marker}/crawl-child">Crawl child</a>${badLink}`,
        ),
      );
      return;
    }
    if (operation === "javascript") {
      sendHtml(
        res,
        200,
        `<!doctype html>
<html>
  <body>
    <article id="rendered">waiting-for-javascript</article>
    <script>
      setTimeout(() => {
        document.querySelector("#rendered").textContent =
          "MARKER:${marker}:javascript-rendered";
      }, 100);
    </script>
  </body>
</html>`,
      );
      return;
    }
    sendHtml(res, 200, markerPage(marker, operation));
    return;
  }

  if (pathname === "/berita") {
    const page = Number(url.searchParams.get("page") ?? "1");
    const pageSize = 10;
    const start = (page - 1) * pageSize;
    const items = ARTICLES.slice(start, start + pageSize);
    const html = `<html><body><h1>Berita</h1><ul>${items.map((a) => `<li><a href="/berita/${a.id}">${a.title}</a> - ${a.date}</li>`).join("")}</ul></body></html>`;
    sendHtml(res, 200, html);
    return;
  }

  const articleMatch = pathname.match(/^\/berita\/(\d+)$/);
  if (articleMatch) {
    const article = ARTICLES.find((a) => a.id === articleMatch[1]);
    if (!article) {
      sendHtml(res, 404, "<html><body><h1>Not Found</h1></body></html>");
      return;
    }
    sendHtml(
      res,
      200,
      `<html><body><article><h1>${article.title}</h1><time>${article.date}</time>${article.body}</article></body></html>`,
    );
    return;
  }

  if (pathname === "/layanan/faq") {
    sendHtml(res, 200, `<html><body><h1>FAQ Layanan Informasi</h1>${faqBody}</body></html>`);
    return;
  }

  if (pathname.startsWith("/redirect/")) {
    if (pathname === "/redirect/private") {
      res.writeHead(302, { Location: "http://169.254.169.254/latest/meta-data/" });
      res.end();
      return;
    }
    if (pathname === "/redirect/external") {
      res.writeHead(302, { Location: "https://outside-domain.example.com/malicious" });
      res.end();
      return;
    }
    sendHtml(res, 404, "<html><body><h1>Not Found</h1></body></html>");
    return;
  }

  const faultMatch = pathname.match(/^\/fault\/(\d{3})$/);
  if (faultMatch) {
    sendJson(res, Number(faultMatch[1]), { error: `fault ${faultMatch[1]}` });
    return;
  }

  if (method === "POST" && pathname === "/__control/fault") {
    if (!authorize(req)) {
      sendJson(res, 403, { error: "forbidden" });
      return;
    }
    let body = "";
    req.on("data", (chunk: Buffer) => (body += chunk.toString()));
    req.on("end", () => {
      try {
        const parsed = JSON.parse(body);
        const mode = parsed.mode;
        if (mode !== "none" && mode !== "http_500" && mode !== "hang") {
          sendJson(res, 400, { error: `invalid mode: ${mode}` });
          return;
        }
        currentFaultMode = mode;
        sendJson(res, 200, { ok: true, mode: currentFaultMode });
      } catch {
        sendJson(res, 400, { error: "invalid" });
      }
    });
    return;
  }

  if (method === "GET" && pathname === "/__control/fault") {
    if (!authorize(req)) {
      sendJson(res, 403, { error: "forbidden" });
      return;
    }
    sendJson(res, 200, { mode: currentFaultMode });
    return;
  }

  if (pathname === "/json/api/data") {
    sendJson(res, 200, { message: "JS fetched API data successfully", timestamp: Date.now() });
    return;
  }

  if (pathname.startsWith("/files/")) {
    const filePath = path.join(__dirname, "../../fixtures/firecrawl", pathname.slice(7));
    if (!fs.existsSync(filePath)) {
      sendHtml(res, 404, "<html><body><h1>Not Found</h1></body></html>");
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    const mime: Record<string, string> = {
      ".pdf": "application/pdf",
      ".png": "image/png",
      ".jpg": "image/jpeg",
      ".jpeg": "image/jpeg",
      ".webp": "image/webp",
      ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    };
    sendBytes(res, 200, fs.readFileSync(filePath), mime[ext] ?? "application/octet-stream");
    return;
  }

  sendHtml(res, 404, "<html><body><h1>Not Found</h1></body></html>");
});

server.listen(PORT, "0.0.0.0", () => {
  process.stdout.write(`Firecrawl fixture listening on http://0.0.0.0:${PORT}\n`);
});
