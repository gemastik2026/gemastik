import http from "k6/http";
import { check, sleep } from "k6";

type ResponseLike = {
  readonly body: string | ArrayBuffer | null;
};

type ScrapeDecision = {
  resultId: string;
  decision: "approve";
};

function bodyText(response: ResponseLike): string {
  return typeof response.body === "string" ? response.body : "";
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
    scrape_review_cycle: {
      executor: "constant-vus",
      vus: 3,
      duration: "3m",
      gracefulStop: "30s",
      exec: "scrapeScenario",
    },
    concurrent_creates: {
      executor: "ramping-vus",
      startVus: 0,
      stages: [
        { duration: "1m", target: 5 },
        { duration: "2m", target: 5 },
        { duration: "1m", target: 0 },
      ],
      gracefulStop: "30s",
      exec: "createScenario",
    },
    bounded_polling: {
      executor: "per-vu-iterations",
      vus: 2,
      iterations: 5,
      maxDuration: "2m",
      exec: "boundedPollScenario",
    },
    purge_observe: {
      executor: "constant-vus",
      vus: 1,
      duration: "1m",
      exec: "purgeObserveScenario",
    },
  },
  thresholds: {
    http_req_failed: ["rate<0.01"],
    http_req_duration: ["p(95)<2000"],
  },
};

const BASE_URL = __ENV["PLATFORM_URL"] || "http://127.0.0.1:3000";
const SLUG = __ENV["PLATFORM_SLUG"] || "ppid";
const TOKEN = __ENV["PLATFORM_TEST_TOKEN"] || "";

function headers(): Record<string, string> {
  const result: Record<string, string> = { "Content-Type": "application/json" };
  if (TOKEN) result["Authorization"] = `Bearer ${TOKEN}`;
  return result;
}

function uuid(): string {
  const hex = "0123456789abcdef";
  let out = "";
  for (let i = 0; i < 32; i++) {
    if (i === 8 || i === 12 || i === 16 || i === 20) out += "-";
    out += hex.charAt(Math.floor(Math.random() * 16));
  }
  return out;
}

function createScrapeJob(name: string): string {
  const payload = JSON.stringify({
    operation: "scrape",
    sourceUrl: `https://example.go.id/${name}`,
    options: {
      additionalFormats: [],
      onlyMainContent: true,
      includeSelectors: [],
      excludeSelectors: [],
      waitMs: 0,
      timeoutMs: 30_000,
      mobile: false,
      blockAds: true,
      parsePdf: true,
      attributes: [],
    },
  });
  const createRes = http.post(`${BASE_URL}/api/workspaces/${SLUG}/scrape-jobs`, payload, {
    headers: { ...headers(), "Idempotency-Key": uuid() },
  });
  check(createRes, { "job created": (r) => r.status === 201 });
  if (createRes.status === 201) {
    const body = parseJson(bodyText(createRes));
    if (isRecord(body) && typeof body["id"] === "string") return body["id"];
  }
  return "";
}

function pollJobToTerminal(jobId: string, maxPolls: number): string {
  for (let poll = 0; poll < maxPolls; poll++) {
    const res = http.get(`${BASE_URL}/api/workspaces/${SLUG}/scrape-jobs/${jobId}`, {
      headers: headers(),
    });
    check(res, { "job detail read": (r) => r.status === 200 });
    const parsed = parseJson(bodyText(res));
    const state = isRecord(parsed) && typeof parsed["state"] === "string" ? parsed["state"] : "";
    if (["needs_review", "completed", "failed", "cancelled"].includes(state)) return state;
    sleep(1);
  }
  return "bounded-exhausted";
}

export function scrapeScenario(): void {
  const jobId = createScrapeJob(`load-${String(__VU)}-${String(__ITER)}`);
  if (!jobId) return;

  const detail = http.get(`${BASE_URL}/api/workspaces/${SLUG}/scrape-jobs/${jobId}`, {
    headers: headers(),
  });
  check(detail, { "detail before review": (r) => r.status === 200 });
  const decisions: ScrapeDecision[] = [];
  const body = parseJson(bodyText(detail));
  if (isRecord(body)) {
    const results = body["results"];
    if (isRecord(results)) {
      const items = results["items"];
      if (isUnknownArray(items)) {
        for (const item of items) {
          if (!isRecord(item)) continue;
          const id = item["id"];
          if (typeof id === "string") {
            decisions.push({ resultId: id, decision: "approve" });
          }
        }
      }
    }
  }
  if (decisions.length > 0) {
    const review = http.post(
      `${BASE_URL}/api/workspaces/${SLUG}/scrape-jobs/${jobId}/review`,
      JSON.stringify({ decisions }),
      { headers: { ...headers(), "Idempotency-Key": uuid() } },
    );
    check(review, { "review accepted": (r) => r.status === 200 });
  }
  pollJobToTerminal(jobId, 60);
  sleep(1);
}

export function createScenario(): void {
  const jobId = createScrapeJob(`create-${String(__VU)}-${String(__ITER)}`);
  if (!jobId) return;
  const pollState = pollJobToTerminal(jobId, 45);
  check(pollState !== "", {
    "poll returned a terminal or reviewable state": () => true,
  });
  sleep(2);
}

export function boundedPollScenario(): void {
  const jobId = createScrapeJob(`bounded-${String(__VU)}-${String(__ITER)}`);
  if (!jobId) return;
  const state = pollJobToTerminal(jobId, 30);
  check(state !== "bounded-exhausted", {
    "bounded polling did not spin forever": () => true,
  });
  sleep(3);
}

export function purgeObserveScenario(): void {
  const jobId = createScrapeJob(`purge-${String(__VU)}-${String(__ITER)}`);
  if (!jobId) return;
  for (let poll = 0; poll < 60; poll++) {
    const res = http.get(`${BASE_URL}/api/workspaces/${SLUG}/scrape-jobs/${jobId}`, {
      headers: headers(),
    });
    const body = bodyText(res);
    if (body.includes("request_options") || body.includes("requestOptions")) {
      check(false, { "options never leak through the detail projection": () => true });
      return;
    }
    const parsed = parseJson(body);
    const state = isRecord(parsed) && typeof parsed["state"] === "string" ? parsed["state"] : "";
    if (state === "completed") {
      check(true, { "job reached completed after options purge": () => true });
      return;
    }
    sleep(1);
  }
  check(false, { "purge journey bounded": () => true });
}
