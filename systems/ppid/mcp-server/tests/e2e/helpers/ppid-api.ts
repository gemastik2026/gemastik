import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import crypto from "node:crypto";

export interface MockPpidApi {
  /** The base URL (e.g. http://127.0.0.1:PORT) */
  baseUrl: string;
  /** Integration bearer token */
  token: string;
  /** Stop the mock server */
  close(): Promise<void>;
}

type RequestHandler = (req: {
  method?: string;
  url?: string;
  headers: Record<string, string | string[] | undefined>;
  body?: unknown;
}) => Promise<{ status: number; body: unknown; headers?: Record<string, string> }>;

function defaultHandler(token: string): RequestHandler {
  return async (req) => {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
    const path = url.pathname;
    const method = (req.method ?? "GET").toUpperCase();

    if (method === "GET" && path === "/api/health") {
      return { status: 200, body: { status: "ok" } };
    }

    const auth = req.headers["authorization"];
    if (auth !== `Bearer ${token}`) {
      return { status: 401, body: { error: "unauthorized" } };
    }

    if (method === "POST") {
      const body = req.body as Record<string, unknown> | undefined;

      switch (path) {
        case "/integration/v1/information-requests/validate": {
          const draft = body ?? {};
          const missing: string[] = [];
          if (!draft.nama_lengkap) missing.push("nama_lengkap");
          if (!draft.nik) missing.push("nik");
          if (missing.length > 0) {
            return { status: 200, body: { valid: false, missing_fields: missing } };
          }
          return { status: 200, body: { valid: true, missing_fields: [] } };
        }

        case "/integration/v1/information-requests": {
          const idempotencyKey = req.headers["idempotency-key"] as string | undefined;
          if (idempotencyKey === "dup-key") {
            return { status: 200, body: { status: "duplicate", ticket_number: "PPID-DUP-001" } };
          }
          if (idempotencyKey === "conflict-key" || idempotencyKey === "conflict-mismatch-key") {
            return { status: 409, body: { error: "conflict" } };
          }
          return {
            status: 200,
            body: {
              status: "submitted",
              ticket_number: `PPID-${crypto.randomBytes(4).toString("hex").toUpperCase()}`,
            },
          };
        }

        case "/integration/v1/objections": {
          const idempotencyKey = req.headers["idempotency-key"] as string | undefined;
          if (idempotencyKey === "objection-dup-key") {
            return {
              status: 200,
              body: { status: "duplicate", ticket_number: "001/KBR/VII/2026" },
            };
          }
          if (idempotencyKey === "objection-conflict-key") {
            return { status: 409, body: { error: "conflict" } };
          }
          return {
            status: 201,
            body: {
              status: "submitted",
              ticket_number: "002/KBR/VII/2026",
            },
          };
        }

        case "/integration/v1/information-requests/lookup": {
          const lookup = body ?? {};
          if (lookup.ticket_number === "UNKNOWN-TICKET" || lookup.nik === "0000000000000000") {
            return { status: 404, body: { error: "not found" } };
          }
          return {
            status: 200,
            body: {
              items: [
                {
                  record_type: "information_request",
                  ticket_number: (lookup.ticket_number as string) ?? "PPID-001",
                  parent_ticket_number: null,
                  rincian_informasi: "Data yang diminta",
                  objection_type: null,
                  objection_reason: null,
                  status: "pending",
                  created_at: "2024-01-01T00:00:00Z",
                  processed_at: null,
                  admin_response: null,
                  rejection_reason: null,
                },
              ],
              page: typeof lookup.page === "number" ? lookup.page : 1,
              page_size:
                typeof lookup.page_size === "number" ? lookup.page_size : lookup.nik ? 5 : 1,
              total_items: 1,
              total_pages: 1,
            },
          };
        }

        case "/integration/v1/public-information/search":
          return {
            status: 200,
            body: {
              items: [
                {
                  ticket_number: "PPID-ARCHIVE-001",
                  rincian_informasi: "Data anggaran yang telah selesai diproses",
                  status: "approved",
                  created_at: "2024-01-01T00:00:00Z",
                  processed_at: "2024-01-02T00:00:00Z",
                },
              ],
              total: 1,
              page: 1,
              page_size: 10,
              years: [2024],
            },
          };

        case "/integration/v1/statistics":
          return {
            status: 200,
            body: {
              information_requests: { total: 4, pending: 1, approved: 2, rejected: 1 },
              objections: { total: 2, pending: 1, responded: 1 },
            },
          };

        case "/integration/v1/information-requests/reconcile": {
          const input = body ?? {};
          if (input.idempotency_key === "00000000-0000-0000-0000-000000000001") {
            return { status: 404, body: { error: "not found" } };
          }
          return {
            status: 200,
            body: {
              record_type: "information_request",
              ticket_number: "PPID-RECONCILE-001",
              parent_ticket_number: null,
              rincian_informasi: "Reconciled data",
              objection_type: null,
              objection_reason: null,
              status: "pending",
              created_at: "2024-01-01T00:00:00Z",
              processed_at: null,
              admin_response: null,
              rejection_reason: null,
            },
          };
        }

        default:
          return { status: 404, body: { error: "not found" } };
      }
    }

    return { status: 404, body: { error: "not found" } };
  };
}

/**
 * Start a real HTTP server mock of the PPID API.
 * Prefer `createMockPpidFetch` for vitest tests when stubbing is possible;
 * use this only when you need a real network listener.
 */
export async function startMockPpidApi(handler?: RequestHandler): Promise<MockPpidApi> {
  const token = crypto.randomBytes(32).toString("hex");
  const h = handler ?? defaultHandler(token);

  const handleRequest = async (req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));

    await new Promise<void>((resolve) => req.on("end", resolve));

    let body: unknown = undefined;
    if (chunks.length > 0) {
      try {
        body = JSON.parse(Buffer.concat(chunks).toString());
      } catch {
        /* empty */
      }
    }

    const result = await h({
      method: req.method,
      url: req.url,
      headers: req.headers,
      body,
    });

    const headers: Record<string, string> = {
      "content-type": "application/json",
      ...(result.headers ?? {}),
    };

    const bodyStr = JSON.stringify(result.body);
    headers["content-length"] = String(Buffer.byteLength(bodyStr));

    res.writeHead(result.status, headers);
    res.end(bodyStr);
  };

  const server: Server = createServer((req, res) => {
    void handleRequest(req, res);
  });

  return new Promise<MockPpidApi>((resolve, reject) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        server.close();
        reject(new Error("Failed to get server address"));
        return;
      }
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        token,
        close: () =>
          new Promise<void>((res) =>
            server.close(() => {
              res();
            }),
          ),
      });
    });
    server.once("error", reject);
  });
}

/**
 * Creates a mock fetch function for the PpidClient that intercepts
 * globalThis.fetch and routes to the provided handler.
 *
 * Preferred for vitest tests because it avoids real HTTP server overhead
 * and response property enumeration issues.
 */
export function createMockPpidFetch(token: string, handler?: RequestHandler) {
  const h = handler ?? defaultHandler(token);

  return async (input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const parsedUrl = new URL(url);
    const reqHeaders: Record<string, string | string[] | undefined> = {};
    if (init?.headers) {
      const hdrs = new Headers(init.headers);
      hdrs.forEach((value, key) => {
        reqHeaders[key.toLowerCase()] = value;
      });
    }

    let body: unknown = undefined;
    if (init?.body) {
      if (init.body instanceof FormData) {
        const draftStr = init.body.get("draft");
        if (draftStr) {
          try {
            body = JSON.parse(draftStr as string);
            body = {
              ...(body as Record<string, unknown>),
              ktp: init.body.get("ktp")
                ? {
                    filename: (init.body.get("ktp") as File).name,
                    size: (init.body.get("ktp") as File).size,
                  }
                : undefined,
            };
          } catch {
            /* empty */
          }
        }
      } else {
        try {
          body = JSON.parse(init.body as string);
        } catch {
          /* empty */
        }
      }
    }

    const result = await h({
      method: init?.method ?? "GET",
      url: parsedUrl.pathname + parsedUrl.search,
      headers: reqHeaders,
      body,
    });

    return {
      ok: result.status >= 200 && result.status < 300,
      status: result.status,
      headers: new Headers(result.headers ?? {}),
      text: async () => JSON.stringify(result.body),
      json: async () => result.body,
    };
  };
}
