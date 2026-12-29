import {
  fail,
  isRecord,
  parseJson,
  requirePositiveInteger,
  requireRepository,
  requireSha,
  requireString,
} from "./lib/contracts.ts";

export interface StatusFetchResponse {
  readonly ok: boolean;
  readonly status: number;
  text(): Promise<string>;
}

export type StatusFetchLike = (url: string, init?: RequestInit) => Promise<StatusFetchResponse>;

export interface NightlyStatusExpectation {
  fetchImpl?: StatusFetchLike | undefined;
  token?: unknown;
  apiUrl?: unknown;
  repository?: unknown;
  candidateSha?: unknown;
  expectedStatusId?: unknown;
  expectedPublisherUserId?: unknown;
  expectedTargetUrl?: unknown;
  context?: unknown;
}

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

export interface VerifiedNightlyStatus {
  id: number;
  state: "success";
  context: string;
  creatorId: number;
  targetUrl: string;
}

export async function verifyNightlyStatus(
  input: NightlyStatusExpectation,
): Promise<VerifiedNightlyStatus> {
  const fetcher = input.fetchImpl ?? globalThis.fetch;
  if (typeof fetcher !== "function") fail("fetch tidak tersedia");
  const token = requireString(input.token, "token");
  const apiBase = requireString(input.apiUrl ?? "https://api.github.com", "api_url").replace(
    /\/+$/,
    "",
  );
  const repository = requireRepository(input.repository, "repository");
  const candidateSha = requireSha(input.candidateSha, "candidate_sha");
  const expectedId = requirePositiveInteger(input.expectedStatusId, "expected_status_id");
  const expectedCreator = requirePositiveInteger(
    input.expectedPublisherUserId,
    "expected_publisher_user_id",
  );
  const expectedTarget = requireString(input.expectedTargetUrl, "expected_target_url");
  const expectedContext = requireString(input.context ?? "nightly-validation", "context");
  for (let page = 1; page <= 20; page += 1) {
    const url = `${apiBase}/repos/${repository}/commits/${candidateSha}/statuses?per_page=100&page=${String(page)}`;
    let response: StatusFetchResponse;
    try {
      response = await fetcher(url, {
        method: "GET",
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${token}`,
          "X-GitHub-Api-Version": "2022-11-28",
        },
      });
    } catch (error: unknown) {
      fail(
        `Pemeriksaan status sebelum push gagal: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    const text = await response.text();
    if (!response.ok) {
      fail(`Pemeriksaan status gagal dengan HTTP ${String(response.status)}`);
    }
    const parsed = parseJson(text, "respons status commit");
    if (!isUnknownArray(parsed)) fail("Respons status commit tidak valid");
    for (const entry of parsed) {
      if (!isRecord(entry)) fail("Entri status commit tidak valid");
      const context = requireString(entry["context"], "status.context");
      if (context.toLowerCase() !== expectedContext.toLowerCase()) continue;
      const id = requirePositiveInteger(entry["id"], "status.id");
      const state = requireString(entry["state"], "status.state");
      if (id !== expectedId) fail("Status terbaru bukan milik percobaan ini");
      if (state !== "success") fail(`Status terbaru belum sukses: ${state}`);
      const creator = entry["creator"];
      if (!isRecord(creator)) fail("Penerbit status tidak tersedia");
      const creatorId = requirePositiveInteger(creator["id"], "status.creator.id");
      if (creatorId !== expectedCreator) fail("Penerbit status tidak cocok");
      const targetUrl = entry["target_url"];
      if (typeof targetUrl !== "string" || targetUrl !== expectedTarget) {
        fail("Target URL status tidak cocok dengan percobaan ini");
      }
      return { id, state: "success", context, creatorId, targetUrl };
    }
    if (parsed.length < 100) break;
  }
  fail("Status nightly-validation untuk kandidat tidak ditemukan");
}
