import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  resolveTriggeringActor,
  verifyRunTriggeringActor,
} from "../scripts/resolve-triggering-actor.ts";
import { isRecord } from "../scripts/lib/contracts.ts";
import { REPOSITORY, REPOSITORY_ID, RUN_ATTEMPT, RUN_ID, cleanupDir, tempDir } from "./helpers.ts";

const script = fileURLToPath(new URL("../scripts/resolve-triggering-actor.ts", import.meta.url));

interface FakeResponse {
  status?: number;
  body?: unknown;
  text?: string;
}

interface FetchCall {
  url: string;
  init: RequestInit;
}

type FakeHandler = (url: string, init: RequestInit, callIndex: number) => FakeResponse;

interface FakeFetch {
  fetchImpl: typeof fetch;
  calls: FetchCall[];
}

function fakeFetch(handler: FakeHandler): FakeFetch {
  const calls: FetchCall[] = [];
  const fetchImpl: typeof fetch = (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const requestInit = init ?? {};
    calls.push({ url, init: requestInit });
    const result = handler(url, requestInit, calls.length);
    const status = result.status ?? 200;
    const body = result.text ?? (result.body === undefined ? "" : JSON.stringify(result.body));
    return Promise.resolve(
      new Response(status === 204 || status === 304 ? null : body, { status }),
    );
  };
  return { fetchImpl, calls };
}

interface RunActor {
  id: number;
  login: string;
}

interface RunRepository {
  id: number;
  full_name: string;
}

interface RunPayload {
  id: number;
  run_attempt: number;
  repository: RunRepository;
  head_repository?: RunRepository;
  triggering_actor?: RunActor | null;
}

function runPayload(overrides: Partial<RunPayload> = {}): RunPayload {
  return {
    id: RUN_ID,
    run_attempt: RUN_ATTEMPT,
    repository: { id: REPOSITORY_ID, full_name: REPOSITORY },
    head_repository: { id: REPOSITORY_ID, full_name: REPOSITORY },
    triggering_actor: { id: 42, login: "ci[bot]" },
    ...overrides,
  };
}

interface ExpectedIdentity {
  repository: string;
  repositoryId: number;
  runId: number;
  runAttempt: number;
  expectedLogin: string;
}

function expected(overrides: Partial<ExpectedIdentity> = {}): ExpectedIdentity {
  return {
    repository: REPOSITORY,
    repositoryId: REPOSITORY_ID,
    runId: RUN_ID,
    runAttempt: RUN_ATTEMPT,
    expectedLogin: "ci[bot]",
    ...overrides,
  };
}

void test("verifyRunTriggeringActor memeriksa repo, run, attempt, login, dan id secara ketat", () => {
  const valid = verifyRunTriggeringActor(runPayload(), expected());
  assert.deepEqual(valid.triggeringActor, { id: 42, login: "ci[bot]" });
  const withoutHeadRepository = runPayload();
  delete withoutHeadRepository.head_repository;
  assert.equal(verifyRunTriggeringActor(withoutHeadRepository, expected()).triggeringActor.id, 42);
  assert.throws(
    () =>
      verifyRunTriggeringActor(
        runPayload({ repository: { id: REPOSITORY_ID, full_name: "evil/repo" } }),
        expected(),
      ),
    /Repo run/,
  );
  assert.throws(
    () =>
      verifyRunTriggeringActor(
        runPayload({ repository: { id: 99, full_name: REPOSITORY } }),
        expected(),
      ),
    /ID repo run/,
  );
  assert.throws(
    () =>
      verifyRunTriggeringActor(
        runPayload({ head_repository: { id: REPOSITORY_ID, full_name: "evil/repo" } }),
        expected(),
      ),
    /Repo head run/,
  );
  assert.throws(
    () =>
      verifyRunTriggeringActor(
        runPayload({ head_repository: { id: 99, full_name: REPOSITORY } }),
        expected(),
      ),
    /ID repo head run/,
  );
  assert.throws(
    () => verifyRunTriggeringActor(runPayload({ id: RUN_ID + 1 }), expected()),
    /ID run/,
  );
  assert.throws(
    () => verifyRunTriggeringActor(runPayload({ run_attempt: RUN_ATTEMPT + 1 }), expected()),
    /percobaan/,
  );
  assert.throws(
    () => verifyRunTriggeringActor(runPayload({ triggering_actor: null }), expected()),
    /triggering_actor/,
  );
  assert.throws(
    () =>
      verifyRunTriggeringActor(
        runPayload({ triggering_actor: { id: 42, login: "other" } }),
        expected(),
      ),
    /Login triggering_actor/,
  );
  assert.throws(
    () =>
      verifyRunTriggeringActor(
        runPayload({ triggering_actor: { id: 0, login: "ci[bot]" } }),
        expected(),
      ),
    /triggering_actor\.id/,
  );
  assert.throws(
    () =>
      verifyRunTriggeringActor(runPayload({ triggering_actor: { id: 42, login: "" } }), expected()),
    /triggering_actor\.login/,
  );
});

void test("resolveTriggeringActor memanggil endpoint attempt dengan token dan gagal tertutup", async () => {
  const fake = fakeFetch(() => ({ body: runPayload() }));
  const result = await resolveTriggeringActor({
    ...expected(),
    token: "api-token",
    fetchImpl: fake.fetchImpl,
  });
  assert.equal(result.repositoryId, REPOSITORY_ID);
  assert.equal(result.runAttempt, RUN_ATTEMPT);
  assert.deepEqual(result.triggeringActor, { id: 42, login: "ci[bot]" });
  assert.equal(fake.calls.length, 1);
  const firstCall = fake.calls[0];
  assert.ok(firstCall);
  assert.equal(
    firstCall.url,
    `https://api.github.com/repos/${REPOSITORY}/actions/runs/${String(RUN_ID)}/attempts/${String(RUN_ATTEMPT)}`,
  );
  const headers = new Headers(firstCall.init.headers);
  assert.equal(headers.get("Authorization"), "Bearer api-token");
  assert.equal(headers.get("Accept"), "application/vnd.github+json");

  const notFound = fakeFetch(() => ({ status: 404 }));
  await assert.rejects(
    resolveTriggeringActor({ ...expected(), token: "api-token", fetchImpl: notFound.fetchImpl }),
    /status HTTP 404/,
  );
  assert.equal(notFound.calls.length, 1);

  const forbidden = fakeFetch(() => ({ status: 403 }));
  await assert.rejects(
    resolveTriggeringActor({ ...expected(), token: "api-token", fetchImpl: forbidden.fetchImpl }),
    /status HTTP 403/,
  );

  const badJson = fakeFetch(() => ({ status: 200, text: "{bukan json" }));
  await assert.rejects(
    resolveTriggeringActor({ ...expected(), token: "api-token", fetchImpl: badJson.fetchImpl }),
    /tidak dapat diurai/,
  );

  const network = fakeFetch(() => {
    throw new Error("jaringan putus");
  });
  await assert.rejects(
    resolveTriggeringActor({ ...expected(), token: "api-token", fetchImpl: network.fetchImpl }),
    /jaringan putus/,
  );

  const noToken = fakeFetch(() => ({ body: runPayload() }));
  await assert.rejects(
    resolveTriggeringActor({ ...expected(), token: "", fetchImpl: noToken.fetchImpl }),
    /GITHUB_TOKEN/,
  );
  assert.equal(noToken.calls.length, 0);
});

interface CliResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

void test("CLI resolve-triggering-actor menulis output ID dan gagal tanpa menulis saat login tidak cocok", async () => {
  const dir = tempDir();
  const requests: { url: string | undefined; authorization: string | undefined }[] = [];
  const server = createServer((request, response) => {
    requests.push({ url: request.url, authorization: request.headers.authorization });
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify(runPayload()));
  });
  try {
    await new Promise<void>((resolveListen) => {
      server.listen(0, "127.0.0.1", () => {
        resolveListen();
      });
    });
    const address = server.address();
    if (address === null || typeof address === "string") {
      throw new Error("Alamat server tidak valid");
    }
    const apiUrl = `http://127.0.0.1:${String(address.port)}`;

    const runCli = (extraArgs: string[], env: NodeJS.ProcessEnv = {}): Promise<CliResult> =>
      new Promise((resolveCli, rejectCli) => {
        const child = spawn(
          process.execPath,
          [
            script,
            "--api-url",
            apiUrl,
            "--repository",
            REPOSITORY,
            "--repository-id",
            String(REPOSITORY_ID),
            "--run-id",
            String(RUN_ID),
            "--run-attempt",
            String(RUN_ATTEMPT),
            ...extraArgs,
          ],
          {
            env: { ...process.env, GITHUB_TOKEN: "cli-token", ...env },
            stdio: ["ignore", "pipe", "pipe"],
          },
        );
        const stdoutStream = child.stdout;
        const stderrStream = child.stderr;
        let stdout = "";
        let stderr = "";
        stdoutStream.setEncoding("utf8");
        stderrStream.setEncoding("utf8");
        stdoutStream.on("data", (chunk: string) => {
          stdout += chunk;
        });
        stderrStream.on("data", (chunk: string) => {
          stderr += chunk;
        });
        child.on("error", (error: Error) => {
          rejectCli(error);
        });
        child.on("close", (status) => {
          resolveCli({ status, stdout, stderr });
        });
      });

    const outputFile = join(dir, "github-output.txt");
    const success = await runCli(["--expected-login", "ci[bot]", "--github-output", outputFile]);
    assert.equal(success.status, 0, success.stderr);
    const parsed: unknown = JSON.parse(success.stdout);
    if (!isRecord(parsed)) {
      throw new Error("Keluaran CLI tidak valid");
    }
    const parsedActor = parsed["triggeringActor"];
    assert.deepEqual(parsedActor, { id: 42, login: "ci[bot]" });
    assert.equal(
      readFileSync(outputFile, "utf8"),
      "triggering_actor_id=42\ntriggering_actor_login=ci[bot]\n",
    );
    assert.equal(requests.length, 1);
    const firstRequest = requests[0];
    assert.ok(firstRequest);
    assert.equal(
      firstRequest.url,
      `/repos/${REPOSITORY}/actions/runs/${String(RUN_ID)}/attempts/${String(RUN_ATTEMPT)}`,
    );
    assert.equal(firstRequest.authorization, "Bearer cli-token");

    const failureOutput = join(dir, "failure-output.txt");
    const failure = await runCli(["--expected-login", "other", "--github-output", failureOutput]);
    assert.notEqual(failure.status, 0);
    assert.match(failure.stderr, /Login triggering_actor tidak cocok/);
    assert.equal(existsSync(failureOutput), false);
  } finally {
    await new Promise<void>((resolveClose) => {
      server.close(() => {
        resolveClose();
      });
    });
    cleanupDir(dir);
  }
});
