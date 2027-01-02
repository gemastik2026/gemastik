import { isRecord } from "./util.ts";

export interface PreviewCandidateAiRuntimeRequest {
  sessionId: number;
  generation: number;
  repositoryId: number;
  prNumber: number;
  candidateSha: string;
  candidateProfileKey: string;
  hostProfileKey: string;
  sourceArchivePath: string;
  workspaceDir: string;
}

export interface PreviewCandidateAiRuntimeHandle {
  rerankBaseUrl: string;
  mineruBaseUrl: string;
  close(): Promise<void>;
}

export interface PreviewCandidateAiRuntimeProvider {
  start(request: PreviewCandidateAiRuntimeRequest): Promise<PreviewCandidateAiRuntimeHandle>;
}

function fail(message: string): never {
  throw new Error(message);
}

function isCloseFunction(value: unknown): value is () => Promise<void> | void {
  return typeof value === "function";
}

function requireLoopbackOrigin(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0 || /[\0\r\n]/.test(value)) {
    fail(`${label} runtime AI kandidat wajib berupa URL loopback`);
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    fail(`${label} runtime AI kandidat tidak valid`);
  }
  if (
    parsed.protocol !== "http:" ||
    parsed.hostname !== "127.0.0.1" ||
    parsed.username.length > 0 ||
    parsed.password.length > 0 ||
    parsed.pathname !== "/" ||
    parsed.search.length > 0 ||
    parsed.hash.length > 0 ||
    parsed.port.length === 0
  ) {
    fail(`${label} runtime AI kandidat wajib berupa origin HTTP loopback tanpa kredensial`);
  }
  const port = Number.parseInt(parsed.port, 10);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    fail(`${label} runtime AI kandidat memiliki port tidak valid`);
  }
  return parsed.origin;
}

export function validatePreviewCandidateAiRuntimeHandle(
  raw: unknown,
  input: { forbiddenOrigins: readonly string[] },
): PreviewCandidateAiRuntimeHandle {
  if (!isRecord(raw)) fail("Handle runtime AI kandidat wajib berupa object");
  const rawClose = raw["close"];
  if (!isCloseFunction(rawClose)) {
    fail("Handle runtime AI kandidat wajib menyediakan close()");
  }
  const rerankBaseUrl = requireLoopbackOrigin(raw["rerankBaseUrl"], "rerankBaseUrl");
  const mineruBaseUrl = requireLoopbackOrigin(raw["mineruBaseUrl"], "mineruBaseUrl");
  if (rerankBaseUrl === mineruBaseUrl) {
    fail("Endpoint reranker dan MinerU kandidat wajib terpisah");
  }
  const forbidden = new Set<string>();
  for (const origin of input.forbiddenOrigins) {
    forbidden.add(new URL(origin).origin);
  }
  for (const [label, origin] of [
    ["rerankBaseUrl", rerankBaseUrl],
    ["mineruBaseUrl", mineruBaseUrl],
  ] as const) {
    if (forbidden.has(origin)) {
      fail(`${label} runtime AI kandidat tidak boleh menunjuk layanan AI host`);
    }
  }
  const close = async (): Promise<void> => {
    await rawClose.call(raw);
  };
  return { rerankBaseUrl, mineruBaseUrl, close };
}

export async function discardPreviewCandidateAiRuntimeHandle(raw: unknown): Promise<void> {
  if (!isRecord(raw)) return;
  const close = raw["close"];
  if (!isCloseFunction(close)) return;
  await Promise.resolve(close.call(raw)).catch(() => undefined);
}
