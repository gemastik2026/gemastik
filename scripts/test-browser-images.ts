import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { build } from "esbuild";
import { chromium } from "playwright";

const root = resolve(import.meta.dirname, "../systems/platform/web");
const bundle = await build({
  stdin: {
    resolveDir: root,
    loader: "tsx",
    contents: [
      "",
      'import {createRoot} from "react-dom/client"',
      'import {InstitutionLogoForm} from "./components/institutions/institution-logo-form"',
      'import {PlaygroundResponse} from "./components/web-scraping/playground-response"',
      'const result={id:"result",title:"QA",state:"acquired",availableArtifacts:["screenshot"]}',
      'const job={id:"job",operation:"scrape",state:"completed",counts:{},results:{items:[result]}}',
      'createRoot(document.getElementById("root")).render(<>',
      ' <InstitutionLogoForm institutionId="qa" institutionName="QA" logoUrl={new URLSearchParams(location.search).get("logo")}/>',
      ' <PlaygroundResponse state={{kind:"job",job}} institutionSlug="qa"/>',
      " </>)",
      "",
    ].join("\n"),
  },
  bundle: true,
  write: false,
  jsx: "automatic",
  define: { "process.env": "{}", "process.env.NODE_ENV": '"production"' },
  alias: { "@": root },
  plugins: [
    {
      name: "isolate-server-action",
      setup(build) {
        build.onResolve({ filter: /platform\/actions$/ }, () => ({
          path: "submit",
          namespace: "test",
        }));
        build.onLoad({ filter: /.*/, namespace: "test" }, () => ({
          contents: 'export function updateInstitutionLogo(){ throw Error("unexpected upload") }',
        }));
      },
    },
  ],
});
const key = randomUUID();
const screenshot = "/api/workspaces/qa/scrape-jobs/job/artifacts/result/screenshot";
const logo = "/api/logo/" + randomUUID();
const image = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
const loaded = new Set<string>();
const server = createServer((req, res): void => {
  if (req.url?.startsWith("/?logo=")) {
    res
      .writeHead(200, { "Content-Type": "text/html" })
      .end('<!doctype html><div id="root"></div><script src="/bundle.js"></script>');
    return;
  }
  if (req.url === "/bundle.js") {
    res.writeHead(200, { "Content-Type": "text/javascript" }).end(bundle.outputFiles[0]?.contents);
    return;
  }
  if (![logo, screenshot].includes(req.url ?? "")) {
    res.writeHead(404).end();
    return;
  }
  if (req.headers.cookie !== "session=" + key) {
    res.writeHead(401).end();
    return;
  }
  loaded.add(req.url ?? "");
  res.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "no-store" }).end(image);
});
const browser = await chromium.launch();
try {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Unable to resolve server port");
  const url = "http://127.0.0.1:" + String(address.port);
  const page = await browser.newPage();
  page.on("pageerror", (e) => {
    console.error(e.stack);
  });
  for (const endpoint of [logo, screenshot])
    assert.equal((await page.request.get(url + endpoint)).status(), 401);
  await page.context().addCookies([{ name: "session", value: key, url, httpOnly: true }]);
  await page.goto(url + "?logo=" + encodeURIComponent(logo));
  await page.getByRole("tab", { name: "Screenshot" }).click();
  for (const alt of ["Logo QA", "Stored result screenshot"]) {
    const img = page.getByAltText(alt);
    await img.scrollIntoViewIfNeeded();
    await img.evaluate((element) => {
      if (!(element instanceof HTMLImageElement)) throw new Error("Expected HTMLImageElement");
      return element.decode();
    });
    assert.equal(
      await img.evaluate((element) =>
        element instanceof HTMLImageElement ? element.naturalWidth : -1,
      ),
      1,
    );
  }
  assert.deepEqual(loaded, new Set([logo, screenshot]));
  console.log("Chromium loaded dynamic logo and authenticated screenshot");
} finally {
  await browser.close();
  server.close();
}
