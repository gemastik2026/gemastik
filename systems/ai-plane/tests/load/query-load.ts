import http from "k6/http";
import { check } from "k6";
import crypto from "k6/crypto";
import encoding from "k6/encoding";

type ResponseLike = {
  readonly body: string | ArrayBuffer | null;
};

type SignedRequest = {
  url: string;
  body: string;
  headers: Record<string, string>;
};

function bodyText(response: ResponseLike): string {
  return typeof response.body === "string" ? response.body : "";
}

export const options = {
  scenarios: {
    five_queries: {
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

function uuid(): string {
  const hex = crypto.sha256(
    `${String(Date.now())}:${String(__VU)}:${String(__ITER)}:${String(Math.random())}`,
    "hex",
  );
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function signedQueryRequest(workspaceKey: string, query: string): SignedRequest {
  const path = `/v1/workspaces/${workspaceKey}/query/stream`;
  const body = JSON.stringify({ query });
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const nonce = uuid();
  const correlation = uuid();
  const canonical = [
    "POST",
    path,
    crypto.sha256(body, "hex"),
    timestamp,
    nonce,
    correlation,
    workspaceKey,
    "",
    "1",
  ].join("\n");
  const signature = crypto.hmac(
    "sha256",
    encoding.b64decode(__ENV["LIGHTRAG_SIGNING_SECRET"] ?? "", "rawstd"),
    canonical,
    "hex",
  );
  return {
    url: `${__ENV["ADAPTER_URL"] ?? ""}${path}`,
    body,
    headers: {
      Authorization: `Bearer ${__ENV["LIGHTRAG_SERVICE_TOKEN"] ?? ""}`,
      "Content-Type": "application/json",
      "X-Gemastik-Timestamp": timestamp,
      "X-Gemastik-Nonce": nonce,
      "X-Gemastik-Correlation-Id": correlation,
      "X-Gemastik-Workspace-Key": workspaceKey,
      "X-Gemastik-Signature": `v1=${signature}`,
    },
  };
}

export default function (): void {
  const request = signedQueryRequest(__ENV["WORKSPACE_KEY"] ?? "", "Apa aturan layanan contoh?");
  const response = http.post(request.url, request.body, {
    headers: request.headers,
    timeout: "21s",
  });
  check(response, {
    "references first": (r) => bodyText(r).split("\n")[0]?.includes('"type":"references"') ?? false,
    "done last": (r) => {
      const lines = bodyText(r).trimEnd().split("\n");
      return lines.at(-1)?.includes('"type":"done"') ?? false;
    },
  });
}
