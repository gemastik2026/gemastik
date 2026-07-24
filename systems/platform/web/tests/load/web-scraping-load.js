import http from "k6/http";
import { check, sleep } from "k6";

export const options = {
  scenarios: {
    crawl_operations: {
      executor: "constant-vus",
      vus: 3,
      duration: "3m",
      gracefulStop: "30s",
      exec: "crawlScenario",
    },
    simultaneous_schedules: {
      executor: "ramping-vus",
      startVus: 0,
      stages: [
        { duration: "1m", target: 5 },
        { duration: "2m", target: 5 },
        { duration: "1m", target: 0 },
      ],
      gracefulStop: "30s",
      exec: "scheduleScenario",
    },
    bulk_snapshots: {
      executor: "per-vu-iterations",
      vus: 2,
      iterations: 5,
      maxDuration: "2m",
      exec: "bulkScenario",
    },
    retention_enforcement: {
      executor: "constant-vus",
      vus: 1,
      duration: "1m",
      exec: "retentionScenario",
    },
  },
  thresholds: {
    http_req_failed: ["rate<0.01"],
    http_req_duration: ["p(95)<2000"],
  },
};

const BASE_URL = __ENV.PLATFORM_URL || "http://127.0.0.1:3000";
const TOKEN = __ENV.PLATFORM_TEST_TOKEN || "";

function headers() {
  return {
    "Content-Type": "application/json",
    ...(TOKEN ? { Authorization: `Bearer ${TOKEN}` } : {}),
  };
}

export function crawlScenario() {
  const payload = JSON.stringify({
    name: `Load Test Crawl ${__VU}:${__ITER}`,
    operation: "crawl",
    seedUrls: ["https://example.go.id/berita"],
    maxPages: 10,
    maxDepth: 2,
  });

  const createRes = http.post(`${BASE_URL}/api/web-scraping/configs`, payload, { headers: headers() });
  check(createRes, { "config created": (r) => r.status === 200 || r.status === 201 });

  sleep(1);
}

export function scheduleScenario() {
  const payload = JSON.stringify({
    name: `Load Test Schedule ${__VU}:${__ITER}`,
    operation: "scrape",
    seedUrls: ["https://example.go.id/layanan/faq"],
    scheduleCron: "0 */6 * * *",
    timezone: "Asia/Jakarta",
  });

  const res = http.post(`${BASE_URL}/api/web-scraping/configs`, payload, { headers: headers() });
  check(res, { "schedule created": (r) => r.status === 200 || r.status === 201 });

  const listRes = http.get(`${BASE_URL}/api/web-scraping/configs`, { headers: headers() });
  check(listRes, { "configs listed": (r) => r.status === 200 });

  sleep(2);
}

export function bulkScenario() {
  const payload = JSON.stringify({
    configId: `load-test-cfg-${__VU}`,
    action: "keep",
    candidateIds: [`candidate-${__VU}-${__ITER}-1`, `candidate-${__VU}-${__ITER}-2`],
  });

  const res = http.post(`${BASE_URL}/api/web-scraping/bulk`, payload, { headers: headers() });
  check(res, { "bulk action submitted": (r) => r.status === 200 || r.status === 202 });

  sleep(3);
}

export function retentionScenario() {
  const res = http.get(`${BASE_URL}/api/web-scraping/configs`, { headers: headers() });
  check(res, { "admin reads succeed": (r) => r.status === 200 });

  sleep(5);
}
