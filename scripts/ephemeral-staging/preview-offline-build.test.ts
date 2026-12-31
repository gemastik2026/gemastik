import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const guestDir = path.join(root, "infra/ephemeral-staging/guest");

function readGuest(file: string): string {
  return readFileSync(path.join(guestDir, file), "utf8");
}

const expectedBuildServices = [
  "platform-api",
  "platform-web",
  "platform-knowledge-worker",
  "platform-attachment-worker",
  "platform-scraping-worker",
  "ppid-api",
  "ppid-web",
  "ppid-mcp-server",
  "dukcapil-api",
  "dukcapil-mcp-server",
  "dpmptsp-api",
  "dpmptsp-mcp-server",
  "lightrag-postgres",
  "lightrag-adapter",
] as const;

void test("komposisi build offline membatasi jaringan dan memakai konteks tepercaya", () => {
  const compose = readGuest("compose.build.preview.yml");
  for (const service of expectedBuildServices) {
    assert.match(compose, new RegExp(`^  ${service}:$`, "m"), service);
  }
  assert.equal((compose.match(/network: none/g) ?? []).length, expectedBuildServices.length);
  assert.equal((compose.match(/pull: false/g) ?? []).length, expectedBuildServices.length);
  assert.equal(
    (compose.match(/offline: \/var\/tmp\/gemastik-preview-build\/offline/g) ?? []).length,
    expectedBuildServices.length,
  );
  assert.doesNotMatch(compose, /network:\s*host|pull:\s*true|docker\.sock/);
  assert.match(
    compose,
    /lightrag-postgres:[\s\S]*context: \/opt\/gemastik-preview\/source\/systems\/ai-plane\/postgres[\s\S]*target: runtime/,
  );
  assert.match(
    compose,
    /lightrag-adapter:[\s\S]*context: \/opt\/gemastik-preview\/source\/systems\/ai-plane[\s\S]*target: runtime/,
  );
  assert.match(compose, /image: "gemastik\/lightrag-postgres:\$\{AI_PLANE_RELEASE_SHA/m);
  assert.match(compose, /image: "gemastik\/lightrag-adapter:\$\{AI_PLANE_RELEASE_SHA/m);
  for (const match of compose.matchAll(
    /dockerfile: \/opt\/gemastik-preview\/dockerfiles\/([^ \n]+)/g,
  )) {
    const dockerfile = match[1];
    assert.ok(dockerfile);
    assert.ok(existsSync(path.join(guestDir, "dockerfiles", dockerfile)), dockerfile);
  }
});

void test("dockerfile offline memakai cache lokal tanpa unduhan jaringan", () => {
  const names = [
    "platform-api",
    "platform-web",
    "ppid-api",
    "ppid-web",
    "ppid-mcp-server",
    "dukcapil-api",
    "dukcapil-mcp-server",
    "dpmptsp-api",
    "dpmptsp-mcp-server",
    "lightrag-adapter",
    "lightrag-postgres",
  ];
  for (const name of names) {
    const dockerfile = readGuest(`dockerfiles/${name}.Dockerfile`);
    assert.match(dockerfile, /--mount=type=bind,from=offline/, name);
    assert.doesNotMatch(dockerfile, /curl\s+-|wget\s+https?:/, name);
    for (const line of dockerfile.split("\n")) {
      if (!line.includes("pip install")) continue;
      assert.match(
        line,
        /pip install (?:--no-index --find-links=\/wheels --require-hashes|--no-deps --no-build-isolation \.)/,
        name,
      );
    }
  }
  const web = readGuest("dockerfiles/platform-web.Dockerfile");
  assert.match(web, /source=fonts,target=\/fonts/);
  assert.match(web, /NEXT_FONT_GOOGLE_MOCKED_RESPONSES=\/fonts\/google-fonts\.json/);
  assert.match(web, /NEXT_TELEMETRY_DISABLED=1/);
  const adapter = readGuest("dockerfiles/lightrag-adapter.Dockerfile");
  assert.match(adapter, /pip install --no-index --find-links=\/wheels --require-hashes/);
  const postgres = readGuest("dockerfiles/lightrag-postgres.Dockerfile");
  assert.match(postgres, /source=archives,target=\/archives/);
});

void test("init guest mengekstrak font dan controller membangun layanan secara offline", () => {
  const init = readGuest("preview-guest-init.sh");
  assert.match(init, /for archive in apt-bookworm apt-trixie npm wheels archives fonts; do/);
  assert.match(init, /tar --no-same-owner --no-same-permissions -xf/);
  const controller = readGuest("preview-controller.ts");
  assert.match(
    controller,
    /const BUILD_COMPOSE_FILE = "\/opt\/gemastik-preview\/source\/compose\.build\.preview\.yml"/,
  );
  assert.match(controller, /for \(const service of config\.services\)/);
  assert.match(controller, /"--env-file",\s*path\.join\(config\.sourceRoot, config\.envFile\)/);
  assert.match(controller, /COMPOSE_PARALLEL_LIMIT: "1"/);
  assert.match(controller, /DOCKER_BUILDKIT: "1"/);
  assert.match(controller, /"--no-build"/);
  assert.match(controller, /"--pull",\s*"never"/);
  assert.doesNotMatch(controller, /"up",[\s\S]{0,80}"--build"/);
});
