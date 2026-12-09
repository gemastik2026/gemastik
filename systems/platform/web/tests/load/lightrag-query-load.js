import http from "k6/http";
import { check, sleep } from "k6";
import crypto from "k6/crypto";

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

function randomSession() {
  return crypto.sha256(`${__VU}:${__ITER}:${Date.now()}`, "hex");
}

export default function lightragQueryLoad() {
  const sessionId = randomSession();
  const baseUrl = __ENV.GOV_AGENT_URL || "http://127.0.0.1:3000";
  const conversationId = __ENV.CONVERSATION_ID || `test-load-${sessionId.slice(0, 12)}`;
  const token = __ENV.GOV_AGENT_TEST_TOKEN;

  const infoPayload = JSON.stringify({
    conversationId,
    message: "Apa batas layanan contoh?",
  });

  const infoResponse = http.post(
    `${baseUrl}/api/gov-agent/message`,
    infoPayload,
    {
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      timeout: "21s",
      tags: { type: "info_query" },
    },
  );

  check(infoResponse, {
    "status 200": (r) => r.status === 200,
    "has session event": (r) => r.body.includes("session"),
    "has answering event": (r) => r.body.includes("answering"),
    "has citations": (r) => r.json("citations") !== undefined || r.body.includes("citations"),
    "has completed": (r) => r.body.includes("completed"),
    "has done": (r) => r.body.includes("done"),
    "first token before end": (r) => {
      const lines = r.body.split("\n").filter(Boolean);
      let firstToken = -1;
      let lastEvent = -1;
      for (let i = 0; i < lines.length; i++) {
        try {
          const ev = JSON.parse(lines[i]);
          if (ev.type === "token" && firstToken === -1) firstToken = i;
          if (ev.type === "done" || ev.type === "completed") lastEvent = i;
        } catch {
          // skip parse errors in load test
        }
      }
      return firstToken >= 0 && lastEvent > firstToken;
    },
    "safe citations no document keys": (r) => {
      try {
        const lines = r.body.split("\n").filter(Boolean);
        for (const line of lines) {
          const ev = JSON.parse(line);
          if (ev.citations) {
            for (const cite of ev.citations) {
              if (cite.documentKey || cite.workspaceKey) return false;
            }
          }
        }
      } catch {
        // skip
      }
      return true;
    },
  });

  sleep(1);
}
