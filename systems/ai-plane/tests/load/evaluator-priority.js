import http from "k6/http";
import { check } from "k6";
import crypto from "k6/crypto";
import encoding from "k6/encoding";

export const options = {
  scenarios: {
    concurrent_eval_and_query: {
      executor: "per-vu-iterations",
      vus: 3,
      iterations: 6,
      maxDuration: "2m",
    },
  },
  thresholds: {
    http_req_failed: ["rate==0"],
    http_req_duration: ["p(95)<=30000"],
  },
};

function uuid() {
  const hex = crypto.sha256(`${Date.now()}:${__VU}:${__ITER}:${Math.random()}`, "hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function signedHeaders(method, path, body, workspaceKey) {
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const nonce = uuid();
  const correlation = uuid();
  const canonical = [
    method, path, crypto.sha256(body, "hex"), timestamp, nonce,
    correlation, workspaceKey, "", "1",
  ].join("\n");
  const signature = crypto.hmac(
    "sha256",
    encoding.b64decode(__ENV.LIGHTRAG_SIGNING_SECRET, "rawstd"),
    canonical,
    "hex",
  );
  return {
    Authorization: `Bearer ${__ENV.LIGHTRAG_SERVICE_TOKEN}`,
    "Content-Type": "application/json",
    "X-Gemastik-Timestamp": timestamp,
    "X-Gemastik-Nonce": nonce,
    "X-Gemastik-Correlation-Id": correlation,
    "X-Gemastik-Workspace-Key": workspaceKey,
    "X-Gemastik-Signature": `v1=${signature}`,
  };
}

export default function () {
  const sessionId = uuid();
  const workspaceKey = __ENV.WORKSPACE_KEY || "test-workspace";
  const evalUrl = `${__ENV.EVALUATOR_URL || "http://127.0.0.1:59631"}`;

  const createBody = JSON.stringify({
    sessionId,
    institutionId: uuid(),
    agentId: uuid(),
    skillRevisionId: uuid(),
    callbackUrl: "http://localhost:0/callback",
  });

  const createResp = http.post(
    `${evalUrl}/v1/workspaces/${workspaceKey}/skill-evaluations`,
    createBody,
    { headers: signedHeaders("POST", `/v1/workspaces/${workspaceKey}/skill-evaluations`, createBody, workspaceKey) },
  );
  check(createResp, {
    "evaluation session created": (r) => r.status === 200 && r.json("status") === "created",
  });

  const commandBody = JSON.stringify({ intent: "generate_eval_set" });
  http.post(
    `${evalUrl}/v1/workspaces/${workspaceKey}/skill-evaluations/${sessionId}/commands`,
    commandBody,
    { headers: signedHeaders("POST", `/v1/workspaces/${workspaceKey}/skill-evaluations/${sessionId}/commands`, commandBody, workspaceKey) },
  );

  const queryPath = `/v1/workspaces/${workspaceKey}/query/stream`;
  const queryBody = JSON.stringify({ query: "Bagaimana aturan layanan ini?" });
  const queryResp = http.post(
    `${__ENV.ADAPTER_URL || "http://127.0.0.1:9621"}${queryPath}`,
    queryBody,
    {
      headers: signedHeaders("POST", queryPath, queryBody, workspaceKey),
      timeout: "21s",
    },
  );
  check(queryResp, {
    "query returns stream": (r) => r.status === 200,
  });

  const deleteResp = http.del(
    `${evalUrl}/v1/workspaces/${workspaceKey}/skill-evaluations/${sessionId}`,
    null,
    { headers: signedHeaders("DELETE", `/v1/workspaces/${workspaceKey}/skill-evaluations/${sessionId}`, "", workspaceKey) },
  );
  check(deleteResp, {
    "evaluation session deleted": (r) => r.status === 200,
  });
}
