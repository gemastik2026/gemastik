import http from "k6/http";
import { check, sleep } from "k6";
import crypto from "k6/crypto";

type ResponseLike = {
  readonly body: string | ArrayBuffer | null;
};

type JsonResponseLike = {
  json(selector?: string): unknown;
};

function bodyText(response: ResponseLike): string {
  return typeof response.body === "string" ? response.body : "";
}

function selectorJson(response: JsonResponseLike, selector: string): unknown {
  return response.json(selector);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

function parseJson(text: string): unknown {
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed;
  } catch {
    return undefined;
  }
}

export const options = {
  scenarios: {
    five_concurrent: {
      executor: "constant-vus",
      vus: 5,
      duration: "5m",
      gracefulStop: "30s",
    },
  },
  thresholds: {
    http_req_failed: ["rate==0"],
    http_req_duration: ["p(95)<=20000"],
  },
};

function randomSession(): string {
  return crypto.sha256(`${String(__VU)}:${String(__ITER)}:${String(Date.now())}`, "hex");
}

export default function lightragQueryLoad(): void {
  const sessionId = randomSession();
  const baseUrl = __ENV["GOV_AGENT_URL"] || "http://127.0.0.1:3000";
  const conversationId = __ENV["CONVERSATION_ID"] || `test-load-${sessionId.slice(0, 12)}`;
  const token = __ENV["GOV_AGENT_TEST_TOKEN"];

  const infoPayload = JSON.stringify({
    conversationId,
    message: "Apa batas layanan contoh?",
  });

  const infoResponse = http.post(`${baseUrl}/api/gov-agent/message`, infoPayload, {
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    timeout: "21s",
    tags: { type: "info_query" },
  });

  check(infoResponse, {
    "status 200": (r) => r.status === 200,
    "has session event": (r) => bodyText(r).includes("session"),
    "has answering event": (r) => bodyText(r).includes("answering"),
    "has citations": (r) =>
      selectorJson(r, "citations") !== undefined || bodyText(r).includes("citations"),
    "has completed": (r) => bodyText(r).includes("completed"),
    "has done": (r) => bodyText(r).includes("done"),
    "first token before end": (r) => {
      const lines = bodyText(r).split("\n").filter(Boolean);
      let firstToken = -1;
      let lastEvent = -1;
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (line === undefined) continue;
        const ev = parseJson(line);
        if (isRecord(ev)) {
          if (ev["type"] === "token" && firstToken === -1) firstToken = i;
          if (ev["type"] === "done" || ev["type"] === "completed") lastEvent = i;
        }
      }
      return firstToken >= 0 && lastEvent > firstToken;
    },
    "safe citations no document keys": (r) => {
      const lines = bodyText(r).split("\n").filter(Boolean);
      for (const line of lines) {
        const ev = parseJson(line);
        if (!isRecord(ev)) continue;
        const citations = ev["citations"];
        if (isUnknownArray(citations)) {
          for (const cite of citations) {
            if (isRecord(cite) && Boolean(cite["documentKey"] || cite["workspaceKey"])) {
              return false;
            }
          }
        }
      }
      return true;
    },
  });

  sleep(1);
}
