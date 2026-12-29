import { resolve } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import {
  appendGithubOutputs,
  fail,
  isRecord,
  jsonOutput,
  optionalArg,
  parseArgs,
  parseJson,
  requireArg,
  requireChoice,
  requirePositiveInteger,
  requireRepository,
  requireSha,
  requireString,
} from "./lib/contracts.ts";

interface FetchResponse {
  readonly ok: boolean;
  readonly status: number;
  text(): Promise<string>;
}

type FetchLike = (url: string, init?: RequestInit) => Promise<FetchResponse>;

type CommitState = "error" | "failure" | "pending" | "success";

const COMMIT_STATES: readonly CommitState[] = ["error", "failure", "pending", "success"];

interface PostCommitStatusOptions {
  fetchImpl?: FetchLike | null | undefined;
  token: unknown;
  apiUrl?: unknown;
  repository: unknown;
  sha: unknown;
  state: unknown;
  context: unknown;
  description: unknown;
  targetUrl?: unknown;
}

interface PostedCommitStatus {
  id: number;
  repository: string;
  sha: string;
  state: CommitState;
  context: string;
}

function validateTargetUrl(value: unknown): string {
  const url = requireString(value, "target_url");
  if (url.length > 2048 || /[\u0000-\u0020\u007f]/.test(url)) {
    fail("target_url wajib memakai https");
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    fail("target_url wajib memakai https");
  }
  if (parsed.protocol !== "https:" || parsed.username !== "" || parsed.password !== "") {
    fail("target_url wajib memakai https");
  }
  return url;
}

export async function postCommitStatus({
  fetchImpl,
  token,
  apiUrl = "https://api.github.com",
  repository,
  sha,
  state,
  context,
  description,
  targetUrl,
}: PostCommitStatusOptions): Promise<PostedCommitStatus> {
  const fetcher = fetchImpl ?? globalThis.fetch;
  if (typeof fetcher !== "function") fail("fetch tidak tersedia");
  const authToken = requireString(token, "token");
  const repo = requireRepository(repository, "repository");
  const commitSha = requireSha(sha, "sha");
  const commitState = requireChoice(state, COMMIT_STATES, "state");
  const statusContext = requireString(context, "context");
  if (statusContext.length > 100) fail("context status melebihi 100 karakter");
  const statusDescription = requireString(description, "description");
  if (statusDescription.length > 140) fail("description status melebihi 140 karakter");
  const body: {
    state: CommitState;
    context: string;
    description: string;
    target_url?: string;
  } = {
    state: commitState,
    context: statusContext,
    description: statusDescription,
  };
  if (targetUrl !== undefined && targetUrl !== "") {
    body.target_url = validateTargetUrl(targetUrl);
  }
  const apiBase = requireString(apiUrl, "api_url").replace(/\/+$/, "");
  const response = await fetcher(`${apiBase}/repos/${repo}/statuses/${commitSha}`, {
    method: "POST",
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${authToken}`,
      "Content-Type": "application/json",
      "X-GitHub-Api-Version": "2022-11-28",
    },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok) {
    fail(`Publikasi status gagal dengan status HTTP ${String(response.status)}`);
  }
  const parsed = parseJson(text, "respons status");
  if (!isRecord(parsed)) fail("Respons status tidak valid");
  const { id: rawId } = parsed;
  const id = requirePositiveInteger(rawId, "status.id");
  return { id, repository: repo, sha: commitSha, state: commitState, context: statusContext };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const result = await postCommitStatus({
    token: requireString(process.env["GH_TOKEN"], "GH_TOKEN"),
    apiUrl: optionalArg(args, "api-url") ?? "https://api.github.com",
    repository: requireArg(args, "repository"),
    sha: requireArg(args, "sha"),
    state: requireArg(args, "state"),
    context: requireArg(args, "context"),
    description: requireArg(args, "description"),
    targetUrl: optionalArg(args, "target-url"),
  });
  appendGithubOutputs(optionalArg(args, "github-output"), { status_id: result.id });
  jsonOutput(result);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error: unknown) => {
    console.error(`[post-status] ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
