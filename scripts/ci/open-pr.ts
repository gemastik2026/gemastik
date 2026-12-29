import { sanitizeEvidence } from "../lib/evidence.ts";
import process from "node:process";
import { fileURLToPath } from "node:url";

interface FetchResponse {
  ok: boolean;
  status?: number | undefined;
  json?: (() => Promise<unknown>) | undefined;
  text?: (() => Promise<string>) | undefined;
}

export type FetchLike = (url: string, init?: RequestInit) => Promise<FetchResponse>;

export interface PullSummary {
  number: number;
  url: string | undefined;
  headSha: string | undefined;
  baseSha: string | undefined;
}

export interface FastGuardResult {
  open: boolean;
  number: number | null;
  url?: string | null | undefined;
  error: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export const FAST_TARGET_BRANCH = "staging";

function matchesPull(
  item: unknown,
  owner: string,
  branch: string,
  baseBranch: string,
): item is Record<string, unknown> {
  if (!isRecord(item)) return false;
  if (item["state"] !== "open") return false;
  const base = item["base"];
  const head = item["head"];
  if (!isRecord(base) || base["ref"] !== baseBranch) return false;
  if (!isRecord(head) || head["ref"] !== branch) return false;
  const repo = head["repo"];
  const repoOwner = isRecord(repo) && isRecord(repo["owner"]) ? repo["owner"]["login"] : undefined;
  const user = head["user"];
  const userLogin = isRecord(user) ? user["login"] : undefined;
  return repoOwner === owner || userLogin === owner;
}

export async function findOpenPullRequest({
  repository,
  branch,
  token,
  fetchImpl = fetch,
  apiUrl = process.env["GITHUB_API_URL"] ?? "https://api.github.com",
  baseBranch = FAST_TARGET_BRANCH,
}: {
  repository: string;
  branch: string;
  token: string;
  fetchImpl?: FetchLike | undefined;
  apiUrl?: string | undefined;
  baseBranch?: string | undefined;
}): Promise<PullSummary | null> {
  const [owner = ""] = repository.split("/");
  const head = `${owner}:${branch}`;
  const url = `${apiUrl}/repos/${repository}/pulls?state=open&base=${encodeURIComponent(baseBranch)}&head=${encodeURIComponent(head)}&per_page=10`;
  const response = await fetchImpl(url, {
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "User-Agent": "gemastik-ci-fast-guard",
      "X-GitHub-Api-Version": "2022-11-28",
    },
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    const detail = response.text ? await response.text() : "";
    throw new Error(`GitHub API ${String(response.status ?? "unknown")}: ${detail}`);
  }
  const pulls: unknown = response.json ? await response.json() : undefined;
  if (!isUnknownArray(pulls)) throw new Error("Respons daftar PR tidak valid");
  const pull = pulls.find((item): item is Record<string, unknown> =>
    matchesPull(item, owner, branch, baseBranch),
  );
  if (!pull) return null;
  const number = pull["number"];
  if (typeof number !== "number") throw new Error("Nomor PR tidak valid");
  const headRecord = isRecord(pull["head"]) ? pull["head"] : {};
  const baseRecord = isRecord(pull["base"]) ? pull["base"] : {};
  return {
    number,
    url: optionalString(pull["html_url"]),
    headSha: optionalString(headRecord["sha"]),
    baseSha: optionalString(baseRecord["sha"]),
  };
}

export async function evaluateFastGuard(
  environment: Record<string, string | undefined>,
  fetchImpl: FetchLike = fetch,
): Promise<FastGuardResult> {
  const repository = environment["GITHUB_REPOSITORY"];
  const ref =
    environment["GITHUB_REF_NAME"] ??
    (environment["GITHUB_REF"] ?? "").replace(/^refs\/heads\//, "");
  const branchArgument = process.argv.indexOf("--branch");
  const branch = branchArgument >= 0 ? process.argv[branchArgument + 1] : ref;
  const baseBranch = environment["BASE_BRANCH"] ?? FAST_TARGET_BRANCH;
  const token = environment["GH_TOKEN"] ?? environment["GITHUB_TOKEN"];
  if (!repository || !branch) throw new Error("GITHUB_REPOSITORY dan nama branch diperlukan");
  if (!token) {
    return { open: false, number: null, error: "Token API GitHub tidak tersedia" };
  }
  try {
    const pull = await findOpenPullRequest({
      repository,
      branch,
      baseBranch,
      token,
      fetchImpl,
    });
    return {
      open: Boolean(pull),
      number: pull?.number ?? null,
      url: pull?.url ?? null,
      error: null,
    };
  } catch (error) {
    return {
      open: false,
      number: null,
      url: null,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

async function main(): Promise<void> {
  const result = await evaluateFastGuard(process.env);
  const lines = [`open=${result.open ? "true" : "false"}`];
  if (result.number) lines.push(`number=${String(result.number)}`);
  if (result.url) lines.push(`url=${result.url}`);
  if (result.error) lines.push(`api_error=${result.error.replace(/\r?\n/g, " ").slice(0, 500)}`);
  const output = `${lines.join("\n")}\n`;
  process.stdout.write(output);
  const outputFile = process.env["GITHUB_OUTPUT"];
  if (outputFile) {
    const fs = await import("node:fs");
    const sanitized = sanitizeEvidence(output);
    fs.appendFileSync(outputFile, typeof sanitized === "string" ? sanitized : String(sanitized));
  }
  if (result.open) {
    console.log(
      `PR terbuka #${String(result.number)} terdeteksi; fast berhenti sebelum instalasi.`,
    );
  } else if (result.error) {
    console.warn(`Pemeriksaan PR terbuka gagal, fast dilanjutkan: ${result.error}`);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
