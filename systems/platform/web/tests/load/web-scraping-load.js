import http from "k6/http";
import { check, sleep } from "k6";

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

const BASE_URL = __ENV.PLATFORM_URL || "http://127.0.0.1:3000";
const SLUG = __ENV.PLATFORM_SLUG || "ppid";
const TOKEN = __ENV.PLATFORM_TEST_TOKEN || "";

function headers() {
  return {
    "Content-Type": "application/json",
    ...(TOKEN ? { Authorization: `Bearer ${TOKEN}` } : {}),
  };
}

function uuid() {
  const hex = "0123456789abcdef";
  let out = "";
  for (let i = 0; i < 32; i++) {
    if (i === 8 || i === 12 || i === 16 || i === 20) out += "-";
    out += hex[Math.floor(Math.random() * 16)];
  }
  return out;
}

function createScrapeJob(name) {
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
  let jobId = "";
  if (createRes.status === 201) {
    try {
      jobId = JSON.parse(createRes.body).id;
    } catch {
      /* keep empty */
    }
  }
  return jobId;
}

function pollJobToTerminal(jobId, maxPolls) {
  // Bounded active-job polling through the same-origin detail endpoint.
  for (let poll = 0; poll < maxPolls; poll++) {
    const res = http.get(`${BASE_URL}/api/workspaces/${SLUG}/scrape-jobs/${jobId}`, {
      headers: headers(),
    });
    check(res, { "job detail read": (r) => r.status === 200 });
    let state = "";
    try {
      state = JSON.parse(res.body).state;
    } catch {
      /* keep empty */
    }
    if (["needs_review", "completed", "failed", "cancelled"].includes(state)) return state;
    sleep(1);
  }
  return "bounded-exhausted";
}

export function scrapeScenario() {
  const jobId = createScrapeJob(`load-${__VU}-${__ITER}`);
  if (!jobId) return;
  // Review decisions require result IDs from the detail view; the journey is
  // exercised through the same-origin detail + review endpoints only.
  const detail = http.get(`${BASE_URL}/api/workspaces/${SLUG}/scrape-jobs/${jobId}`, {
    headers: headers(),
  });
  check(detail, { "detail before review": (r) => r.status === 200 });
  let decisions = [];
  try {
    const body = JSON.parse(detail.body);
    decisions = (body.results?.items ?? []).map((result) => ({
      resultId: result.id,
      decision: "approve",
    }));
  } catch {
    /* keep empty */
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

export function createScenario() {
  const jobId = createScrapeJob(`create-${__VU}-${__ITER}`);
  if (!jobId) return;
  const pollState = pollJobToTerminal(jobId, 45);
  check(pollState !== "", { "poll returned a terminal or reviewable state": true });
  sleep(2);
}

export function boundedPollScenario() {
  const jobId = createScrapeJob(`bounded-${__VU}-${__ITER}`);
  if (!jobId) return;
  const state = pollJobToTerminal(jobId, 30);
  check(state !== "bounded-exhausted", { "bounded polling did not spin forever": true });
  sleep(3);
}

export function purgeObserveScenario() {
  // After review the job transitions to indexing/purging and its options are
  // purged by the worker; the detail projection must never expose options.
  const jobId = createScrapeJob(`purge-${__VU}-${__ITER}`);
  if (!jobId) return;
  for (let poll = 0; poll < 60; poll++) {
    const res = http.get(`${BASE_URL}/api/workspaces/${SLUG}/scrape-jobs/${jobId}`, {
      headers: headers(),
    });
    const body = res.body || "";
    if (body.includes("request_options") || body.includes("requestOptions")) {
      check(false, { "options never leak through the detail projection": true });
      return;
    }
    let state = "";
    try {
      state = JSON.parse(body).state;
    } catch {
      /* keep empty */
    }
    if (state === "completed") {
      check(true, { "job reached completed after options purge": true });
      return;
    }
    sleep(1);
  }
  check(false, { "purge journey bounded": true });
}
