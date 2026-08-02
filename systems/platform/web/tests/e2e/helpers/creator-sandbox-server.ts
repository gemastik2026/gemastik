import http from "node:http";
import { randomUUID } from "node:crypto";

const PORT = 9631;
const TOKEN = process.env.CREATOR_SANDBOX_TOKEN ?? "";

const FORBIDDEN_AUTHORITY_FIELDS = [
  "authorization",
  "cookie",
  "password",
  "token",
  "secret",
  "credential",
  "credentials",
  "api_key",
  "apikey",
  "endpoint",
  "network",
  "mounts",
  "mount",
  "database",
  "storage",
  "env",
  "key",
  "header",
  "headers",
];

const ALLOWED_SANDBOX_FIELDS = new Set([
  "request_id",
  "argv",
  "package_files",
  "input_files",
]);

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (chunk: Buffer) => (body += chunk.toString()));
    req.on("end", () => resolve(body));
    req.on("error", reject);
  });
}

function respondJson(res: http.ServerResponse, status: number, data: unknown) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(data));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasDisallowedField(value: unknown): string | null {
  if (!isRecord(value)) return "request";
  for (const key of Object.keys(value)) {
    if (!ALLOWED_SANDBOX_FIELDS.has(key)) return `request.${key}`;
  }
  return null;
}

function hasForbiddenAuthorityFields(value: unknown, path = "request"): string | null {
  if (typeof value === "string") return null;
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      const violation = hasForbiddenAuthorityFields(value[index], `${path}[${index}]`);
      if (violation) return violation;
    }
    return null;
  }
  if (!isRecord(value)) return null;
  for (const [entryKey, entry] of Object.entries(value)) {
    const normalized = entryKey.toLocaleLowerCase("en-US");
    if (FORBIDDEN_AUTHORITY_FIELDS.some((field) => normalized.includes(field))) {
      return `${path}.${entryKey}`;
    }
    const violation = hasForbiddenAuthorityFields(entry, `${path}.${entryKey}`);
    if (violation) return violation;
  }
  return null;
}

function passedResult() {
  return {
    request_id: randomUUID(),
    status: "passed",
    exit_code: 0,
    stdout: "fixture sandbox: script check passed\n",
    stderr: "",
    error_code: null,
  };
}

function unavailableResult() {
  return {
    request_id: randomUUID(),
    status: "unavailable",
    exit_code: null,
    stdout: "",
    stderr: "",
    error_code: "fixture_sandbox_unavailable",
  };
}

const server = http.createServer((req, res) => {
  res.setHeader("Content-Type", "application/json");

  const authorization = req.headers.authorization ?? "";
  if (authorization !== `Bearer ${TOKEN}`) {
    respondJson(res, 401, { error: "unauthorized" });
    return;
  }

  if (req.method === "GET" && req.url === "/health") {
    respondJson(res, 200, { status: "ok" });
    return;
  }

  if (req.method === "POST" && req.url === "/v1/checks") {
    readBody(req).then((bodyText) => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(bodyText);
      } catch {
        respondJson(res, 422, { error: "invalid request" });
        return;
      }
      const disallowed = hasDisallowedField(parsed);
      if (disallowed) {
        respondJson(res, 422, { error: `disallowed field ${disallowed}` });
        return;
      }
      const violation = hasForbiddenAuthorityFields(parsed);
      if (violation) {
        respondJson(res, 422, { error: `forbidden authority field ${violation}` });
        return;
      }
      if (!isRecord(parsed) || !Array.isArray(parsed.argv)) {
        respondJson(res, 422, { error: "argv required" });
        return;
      }
      const argv = parsed.argv.map((entry) => String(entry));

      if (argv.some((entry) => entry.includes("fixture-sandbox-abort"))) {
        // Hold the request open until the browser aborts it. The sandbox
        // client observes an AbortError and the Creator surfaces a stopped
        // operation while retaining the last stable snapshot.
        const keepAlive = setInterval(() => {
          res.write(" ");
        }, 15_000);
        res.on("close", () => clearInterval(keepAlive));
        return;
      }

      if (argv.some((entry) => entry.includes("fixture-sandbox-unavailable"))) {
        respondJson(res, 200, unavailableResult());
        return;
      }

      respondJson(res, 200, passedResult());
    });
    return;
  }

  respondJson(res, 404, { error: "not found" });
});

server.listen(PORT, "127.0.0.1", () => {
  process.stdout.write(`Creator sandbox mock listening on http://127.0.0.1:${PORT}\n`);
});
