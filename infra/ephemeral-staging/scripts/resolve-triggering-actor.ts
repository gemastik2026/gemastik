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
  requirePositiveInteger,
  requireRepository,
  requireString,
} from "./lib/contracts.ts";

export interface FetchResponseLike {
  ok: boolean;
  status: number;
  text(): Promise<string>;
}

export type FetchLike = (url: string, init?: RequestInit) => Promise<FetchResponseLike>;

export interface TriggeringActorExpectedInput {
  repository?: unknown;
  repositoryId?: unknown;
  runId?: unknown;
  runAttempt?: unknown;
  expectedLogin?: unknown;
  triggeringActorLogin?: unknown;
}

export interface TriggeringActorResult {
  repository: string;
  repositoryId: number;
  runId: number;
  runAttempt: number;
  triggeringActor: { id: number; login: string };
}

export interface ResolveTriggeringActorInput {
  token?: unknown;
  apiUrl?: unknown;
  repository?: unknown;
  repositoryId?: unknown;
  runId?: unknown;
  runAttempt?: unknown;
  expectedLogin?: unknown;
  fetchImpl?: FetchLike | undefined;
}

function apiHeaders(token: string): Record<string, string> {
  return {
    Accept: "application/vnd.github+json",
    Authorization: `Bearer ${token}`,
    "X-GitHub-Api-Version": "2022-11-28",
  };
}

async function fetchRunMetadata(
  fetchImpl: FetchLike,
  url: string,
  token: string,
): Promise<unknown> {
  const response = await fetchImpl(url, { headers: apiHeaders(token) });
  const text = await response.text();
  if (!response.ok) {
    fail(`Pengambilan metadata run gagal dengan status HTTP ${String(response.status)}`);
  }
  return parseJson(text, "metadata run");
}

export function verifyRunTriggeringActor(
  run: unknown,
  expected: TriggeringActorExpectedInput,
): TriggeringActorResult {
  const runRecord = isRecord(run) ? run : fail("Data run tidak valid");
  const repository = requireRepository(expected.repository, "repository");
  const repositoryId = requirePositiveInteger(expected.repositoryId, "repository_id");
  const runId = requirePositiveInteger(expected.runId, "run_id");
  const runAttempt = requirePositiveInteger(expected.runAttempt, "run_attempt");
  const expectedLogin = requireString(
    expected.expectedLogin ?? expected.triggeringActorLogin,
    "triggering_actor_login",
  );
  const actualRunId = requirePositiveInteger(runRecord["id"], "run.id");
  if (actualRunId !== runId) fail("ID run tidak cocok");
  const actualAttempt = requirePositiveInteger(runRecord["run_attempt"], "run.run_attempt");
  if (actualAttempt !== runAttempt) fail("Nomor percobaan run tidak cocok");
  const rawRepository = runRecord["repository"];
  if (!isRecord(rawRepository)) fail("Repo run tidak valid");
  const runRepository = rawRepository;
  if (requireRepository(runRepository["full_name"], "run.repository.full_name") !== repository) {
    fail("Repo run tidak cocok");
  }
  if (requirePositiveInteger(runRepository["id"], "run.repository.id") !== repositoryId) {
    fail("ID repo run tidak cocok");
  }
  if (Object.hasOwn(runRecord, "head_repository")) {
    const rawHeadRepository = runRecord["head_repository"];
    if (!isRecord(rawHeadRepository)) fail("Repo head run tidak valid");
    const headRepository = rawHeadRepository;
    if (
      requireRepository(headRepository["full_name"], "run.head_repository.full_name") !== repository
    ) {
      fail("Repo head run tidak cocok");
    }
    if (requirePositiveInteger(headRepository["id"], "run.head_repository.id") !== repositoryId) {
      fail("ID repo head run tidak cocok");
    }
  }
  const triggeringActor = runRecord["triggering_actor"];
  if (!isRecord(triggeringActor)) fail("triggering_actor run tidak tersedia");
  const id = requirePositiveInteger(triggeringActor["id"], "run.triggering_actor.id");
  const login = requireString(triggeringActor["login"], "run.triggering_actor.login");
  if (login !== expectedLogin) fail("Login triggering_actor tidak cocok");
  return { repository, repositoryId, runId, runAttempt, triggeringActor: { id, login } };
}

export async function resolveTriggeringActor(
  input: ResolveTriggeringActorInput,
): Promise<TriggeringActorResult> {
  const fetchImpl: FetchLike | undefined = input.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== "function") fail("fetch tidak tersedia");
  const token = requireString(input.token, "GITHUB_TOKEN");
  const apiUrl = requireString(input.apiUrl ?? "https://api.github.com", "api_url").replace(
    /\/+$/,
    "",
  );
  const repository = requireRepository(input.repository, "repository");
  const repositoryId = requirePositiveInteger(input.repositoryId, "repository_id");
  const runId = requirePositiveInteger(input.runId, "run_id");
  const runAttempt = requirePositiveInteger(input.runAttempt, "run_attempt");
  const expectedLogin = requireString(input.expectedLogin, "expected_login");
  const url = `${apiUrl}/repos/${repository}/actions/runs/${String(runId)}/attempts/${String(runAttempt)}`;
  const run = await fetchRunMetadata(fetchImpl, url, token);
  return verifyRunTriggeringActor(run, {
    repository,
    repositoryId,
    runId,
    runAttempt,
    expectedLogin,
  });
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const result = await resolveTriggeringActor({
    token: requireString(process.env["GITHUB_TOKEN"], "GITHUB_TOKEN"),
    apiUrl: optionalArg(args, "api-url") ?? "https://api.github.com",
    repository: requireArg(args, "repository"),
    repositoryId: requireArg(args, "repository-id"),
    runId: requireArg(args, "run-id"),
    runAttempt: requireArg(args, "run-attempt"),
    expectedLogin: requireArg(args, "expected-login"),
  });
  appendGithubOutputs(optionalArg(args, "github-output"), {
    triggering_actor_id: result.triggeringActor.id,
    triggering_actor_login: result.triggeringActor.login,
  });
  jsonOutput(result);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error: unknown) => {
    console.error(
      `[resolve-triggering-actor] ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exitCode = 1;
  });
}
