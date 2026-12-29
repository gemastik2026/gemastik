import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { fileURLToPath } from "node:url";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  verifyExpectedJobs,
  verifyPublicRun,
  verifyRunMetadata,
} from "../scripts/verify-public-run.ts";
import {
  assertControllerIsolation,
  deriveRunnerLabel,
  validateRunnerRequest,
} from "../scripts/runner-guard.ts";
import { createAppJwt, mintInstallationToken, revokeToken } from "../scripts/github-app-token.ts";
import { generateJitRunner, verifyRunnerRemoved } from "../scripts/jit-runner.ts";
import { postCommitStatus } from "../scripts/post-status.ts";
import { verifyNightlyStatus } from "../scripts/verify-nightly-status.ts";
import { isRecord } from "../scripts/lib/contracts.ts";
import {
  CORRELATION,
  JOB_ID,
  REPOSITORY,
  REPOSITORY_ID,
  RUN_ATTEMPT,
  RUN_ID,
  SHA_A,
  SHA_B,
  validRunEvidence,
} from "./helpers.ts";

interface FakeResponse {
  status?: number;
  body?: unknown;
  text?: string;
}

interface FetchCall {
  url: string;
  init: RequestInit;
}

type FakeHandler = (
  url: string,
  init: RequestInit,
  callIndex: number,
) => FakeResponse | Promise<FakeResponse>;

interface FakeFetch {
  fetchImpl: typeof fetch;
  calls: FetchCall[];
}

function fakeFetch(handler: FakeHandler): FakeFetch {
  const calls: FetchCall[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const requestInit = init ?? {};
    calls.push({ url, init: requestInit });
    const result = await handler(url, requestInit, calls.length);
    const status = result.status ?? 200;
    const body = result.text ?? (result.body === undefined ? "" : JSON.stringify(result.body));
    return new Response(status === 204 || status === 304 ? null : body, { status });
  };
  return { fetchImpl, calls };
}

function parseBodyRecord(init: RequestInit): Record<string, unknown> {
  if (typeof init.body !== "string") throw new Error("Body permintaan tidak valid");
  const parsed: unknown = JSON.parse(init.body);
  if (!isRecord(parsed)) throw new Error("Body permintaan bukan objek");
  return parsed;
}

interface GitHubActor {
  id: number;
  login: string;
}

interface GitHubRepository {
  id: number;
  full_name: string;
}

interface RunPayload {
  id: number;
  repository: GitHubRepository;
  head_repository?: GitHubRepository;
  path: string;
  event: string;
  head_branch: string;
  head_sha: string;
  run_attempt: number;
  display_title: string;
  status: string;
  conclusion: string | null;
  triggering_actor: GitHubActor | null;
  pull_requests: unknown[];
}

function runPayload(overrides: Partial<RunPayload> = {}): RunPayload {
  return {
    id: RUN_ID,
    repository: { id: REPOSITORY_ID, full_name: REPOSITORY },
    head_repository: { id: REPOSITORY_ID, full_name: REPOSITORY },
    path: ".github/workflows/nightly.yml",
    event: "schedule",
    head_branch: "main",
    head_sha: SHA_A,
    run_attempt: RUN_ATTEMPT,
    display_title: "Nightly 100-1",
    status: "completed",
    conclusion: "success",
    triggering_actor: { id: 42, login: "ci[bot]" },
    pull_requests: [],
    ...overrides,
  };
}

interface RunExpected {
  runId: number;
  repository: string;
  repositoryId: number;
  workflowPath: string;
  expectedMainSha: string;
  correlationId: string;
  runAttempt: number;
  allowedActorIds: number[];
  allowedActorLogins: string[];
}

function runExpected(overrides: Partial<RunExpected> = {}): RunExpected {
  return {
    runId: RUN_ID,
    repository: REPOSITORY,
    repositoryId: REPOSITORY_ID,
    workflowPath: ".github/workflows/nightly.yml",
    expectedMainSha: SHA_A,
    correlationId: CORRELATION,
    runAttempt: RUN_ATTEMPT,
    allowedActorIds: [42],
    allowedActorLogins: ["ci[bot]"],
    ...overrides,
  };
}

interface JobPayload {
  id: number | string;
  run_id: number;
  run_attempt: number;
  name: string;
  status: string;
  conclusion: string | null;
}

void test("verifyRunMetadata memvalidasi identitas repo, run, attempt, SHA, dan event secara ketat", () => {
  const expected = runExpected();
  assert.equal(verifyRunMetadata(runPayload(), expected).conclusion, "success");
  assert.throws(
    () =>
      verifyRunMetadata(
        runPayload({ repository: { id: REPOSITORY_ID, full_name: "evil/repo" } }),
        expected,
      ),
    /Repo run/,
  );
  assert.throws(
    () =>
      verifyRunMetadata(runPayload({ repository: { id: 99, full_name: REPOSITORY } }), expected),
    /ID repo/,
  );
  assert.throws(
    () =>
      verifyRunMetadata(
        runPayload({ head_repository: { id: 99, full_name: REPOSITORY } }),
        expected,
      ),
    /ID repo head/,
  );
  assert.throws(() => verifyRunMetadata(runPayload({ head_sha: SHA_B }), expected), /SHA workflow/);
  assert.throws(() => verifyRunMetadata(runPayload({ event: "push" }), expected), /event/);
  assert.throws(() => verifyRunMetadata(runPayload({ event: "pull_request" }), expected), /event/);
  assert.throws(() => verifyRunMetadata(runPayload({ run_attempt: 2 }), expected), /percobaan/);
  assert.throws(
    () => verifyRunMetadata(runPayload({ path: ".github/workflows/other.yml" }), expected),
    /Path workflow/,
  );
  assert.throws(
    () => verifyRunMetadata(runPayload(), { ...expected, correlationId: "salah-korelasi" }),
    /correlation_id/,
  );
  assert.throws(
    () =>
      verifyRunMetadata(runPayload(), {
        ...expected,
        allowedActorIds: [],
        allowedActorLogins: [],
      }),
    /Daftar identitas/,
  );
  assert.throws(
    () => verifyRunMetadata(runPayload({ triggering_actor: { id: 99, login: "other" } }), expected),
    /tidak diizinkan/,
  );
  assert.throws(
    () => verifyRunMetadata(runPayload({ pull_requests: [{ number: 1 }] }), expected),
    /pull request/,
  );
  assert.throws(
    () => verifyRunMetadata(runPayload({ conclusion: "failure" }), expected),
    /selesai tanpa sukses/,
  );
});

void test("verifyExpectedJobs menolak job hilang, duplikat, non-numerik, dilewati, dan beda percobaan", () => {
  const jobs: JobPayload[] = [
    {
      id: 1,
      run_id: RUN_ID,
      run_attempt: RUN_ATTEMPT,
      name: "prepare",
      status: "completed",
      conclusion: "success",
    },
    {
      id: 2,
      run_id: RUN_ID,
      run_attempt: RUN_ATTEMPT,
      name: "security / scan (javascript-typescript)",
      status: "completed",
      conclusion: "success",
    },
  ];
  const firstJob = jobs[0];
  const secondJob = jobs[1];
  assert.ok(firstJob);
  assert.ok(secondJob);
  const summary = verifyExpectedJobs({
    jobs,
    expectedJobs: ["prepare", "security / scan (javascript-typescript)"],
    runId: RUN_ID,
    runAttempt: RUN_ATTEMPT,
  });
  assert.equal(summary.jobCount, 2);
  assert.deepEqual(summary.jobIds, [1, 2]);
  const withOptionalSkipped = verifyExpectedJobs({
    jobs: [
      ...jobs,
      {
        id: 3,
        run_id: RUN_ID,
        run_attempt: RUN_ATTEMPT,
        name: "ephemeral-staging / recover-provision",
        status: "completed",
        conclusion: "skipped",
      },
    ],
    expectedJobs: ["prepare", "security / scan (javascript-typescript)"],
    runId: RUN_ID,
    runAttempt: RUN_ATTEMPT,
  });
  assert.equal(withOptionalSkipped.jobCount, 3);
  assert.throws(
    () =>
      verifyExpectedJobs({
        jobs: [
          ...jobs,
          {
            id: 4,
            run_id: RUN_ID,
            run_attempt: RUN_ATTEMPT,
            name: "ephemeral-staging / recover-provision",
            status: "completed",
            conclusion: "failure",
          },
        ],
        expectedJobs: ["prepare", "security / scan (javascript-typescript)"],
        runId: RUN_ID,
        runAttempt: RUN_ATTEMPT,
      }),
    /Job tambahan.*tidak sukses/,
  );
  assert.throws(
    () =>
      verifyExpectedJobs({
        jobs,
        expectedJobs: ["prepare", "security / scan (javascript-typescript)", "test"],
        runId: RUN_ID,
        runAttempt: RUN_ATTEMPT,
      }),
    /hilang/,
  );
  assert.throws(
    () =>
      verifyExpectedJobs({
        jobs: [...jobs, { ...secondJob }],
        expectedJobs: ["prepare", "security / scan (javascript-typescript)"],
        runId: RUN_ID,
        runAttempt: RUN_ATTEMPT,
      }),
    /duplikat/,
  );
  assert.throws(
    () =>
      verifyExpectedJobs({
        jobs: [{ ...firstJob, id: "1" }],
        expectedJobs: ["prepare"],
        runId: RUN_ID,
        runAttempt: RUN_ATTEMPT,
      }),
    /numerik/,
  );
  assert.throws(
    () =>
      verifyExpectedJobs({
        jobs: [{ ...firstJob, conclusion: "skipped" }],
        expectedJobs: ["prepare"],
        runId: RUN_ID,
        runAttempt: RUN_ATTEMPT,
      }),
    /tidak sukses/,
  );
  assert.throws(
    () =>
      verifyExpectedJobs({
        jobs: [{ ...firstJob, run_attempt: 2 }],
        expectedJobs: ["prepare"],
        runId: RUN_ID,
        runAttempt: RUN_ATTEMPT,
      }),
    /percobaan lain/,
  );
});

void test("verifyRun mengumpulkan bukti job lengkap lewat paginasi pada percobaan yang benar", async () => {
  const jobs: JobPayload[] = [
    {
      id: 10,
      run_id: RUN_ID,
      run_attempt: RUN_ATTEMPT,
      name: "prepare",
      status: "completed",
      conclusion: "success",
    },
    {
      id: 11,
      run_id: RUN_ID,
      run_attempt: RUN_ATTEMPT,
      name: "security / scan (actions)",
      status: "completed",
      conclusion: "success",
    },
    {
      id: 12,
      run_id: RUN_ID,
      run_attempt: RUN_ATTEMPT,
      name: "release-validation",
      status: "completed",
      conclusion: "success",
    },
  ];
  const fake = fakeFetch((url) => {
    if (url.includes("/attempts/1/jobs")) {
      const page = Number(new URL(url).searchParams.get("page"));
      const slice = page === 1 ? jobs.slice(0, 2) : jobs.slice(2);
      return { body: { total_count: jobs.length, jobs: slice } };
    }
    if (url.endsWith("/actions/runs/100/attempts/1")) return { body: runPayload() };
    return { status: 404 };
  });
  const evidence = await verifyPublicRun({
    fetchImpl: fake.fetchImpl,
    token: "token",
    repository: REPOSITORY,
    repositoryId: REPOSITORY_ID,
    workflowPath: ".github/workflows/nightly.yml",
    runId: RUN_ID,
    runAttempt: RUN_ATTEMPT,
    candidateSha: SHA_B,
    expectedMainSha: SHA_A,
    correlationId: CORRELATION,
    allowedActorIds: [42],
    allowedActorLogins: [],
    expectedJobs: ["prepare", "security / scan (actions)", "release-validation"],
    wait: false,
  });
  assert.equal(evidence.kind, "run-evidence");
  assert.equal(evidence.version, 2);
  assert.equal(evidence.repositoryId, REPOSITORY_ID);
  assert.equal(evidence.jobCount, 3);
  assert.equal(evidence.conclusion, "success");
  assert.equal(
    fake.calls.some((call) => call.url.includes("/attempts/1/jobs")),
    true,
  );
});

void test("validateRunnerRequest menerima permintaan sah dan menolak jalur berbahaya", () => {
  const label = deriveRunnerLabel({
    runId: RUN_ID,
    runAttempt: RUN_ATTEMPT,
    nonce: "run-123456",
  });
  const policy = {
    repository: REPOSITORY,
    repositoryId: REPOSITORY_ID,
    protectedBranch: "refs/heads/main",
    allowedWorkflowPaths: [".github/workflows/nightly.yml"],
    expectedRunId: RUN_ID,
    expectedRunAttempt: RUN_ATTEMPT,
    expectedJobId: JOB_ID,
    expectedLabel: label,
  };
  const request = {
    repository: REPOSITORY,
    repositoryId: REPOSITORY_ID,
    headRepository: { id: REPOSITORY_ID, fullName: REPOSITORY },
    workflowRef: `${REPOSITORY}/.github/workflows/nightly.yml@refs/heads/main`,
    event: "schedule",
    ref: "refs/heads/main",
    runId: RUN_ID,
    runAttempt: RUN_ATTEMPT,
    jobId: JOB_ID,
    labels: ["self-hosted", label],
  };
  assert.equal(validateRunnerRequest(request, policy).label, label);
  assert.equal(validateRunnerRequest(request, policy).jobId, JOB_ID);
  assert.throws(
    () => validateRunnerRequest({ ...request, repository: "evil/fork" }, policy),
    /repo lain/,
  );
  assert.throws(() => validateRunnerRequest({ ...request, repositoryId: 99 }, policy), /ID repo/);
  assert.throws(
    () =>
      validateRunnerRequest(
        { ...request, headRepository: { id: 99, fullName: REPOSITORY } },
        policy,
      ),
    /ID head repo/,
  );
  assert.throws(
    () => validateRunnerRequest({ ...request, headRepository: "evil/fork" }, policy),
    /fork/,
  );
  assert.throws(
    () => validateRunnerRequest({ ...request, event: "pull_request", pullRequest: {} }, policy),
    /pull request/,
  );
  assert.throws(
    () => validateRunnerRequest({ ...request, ref: "refs/heads/feature" }, policy),
    /cabang terlindungi/,
  );
  assert.throws(
    () =>
      validateRunnerRequest(
        {
          ...request,
          workflowRef: `${REPOSITORY}/.github/workflows/other.yml@refs/heads/main`,
        },
        policy,
      ),
    /tidak dikenal/,
  );
  assert.throws(
    () =>
      validateRunnerRequest(
        {
          ...request,
          workflowRef: `${REPOSITORY}/.github/workflows/nightly.yml@refs/heads/feature`,
        },
        policy,
      ),
    /cabang terlindungi/,
  );
  assert.throws(() => validateRunnerRequest({ ...request, runAttempt: 2 }, policy), /runAttempt/);
  assert.throws(() => validateRunnerRequest({ ...request, jobId: "777" }, policy), /numerik/);
  assert.throws(() => validateRunnerRequest({ ...request, jobId: 778 }, policy), /jobId/);
  assert.throws(
    () => validateRunnerRequest({ ...request, labels: ["self-hosted"] }, policy),
    /Label unik/,
  );
  assert.throws(() => deriveRunnerLabel({ runId: 1, runAttempt: 1, nonce: "pendek" }), /nonce/);
  assert.throws(
    () => deriveRunnerLabel({ runId: 1, runAttempt: 1, nonce: "nonce dengan spasi" }),
    /nonce/,
  );
});

void test("assertControllerIsolation memisahkan controller dan kandidat", () => {
  assert.deepEqual(
    assertControllerIsolation({
      controllerRoot: "/opt/gemastik-ci/controller",
      candidateRoot: "/srv/ephemeral-staging/runs/1-1/checkout",
      requestedPath: "/opt/gemastik-ci/controller/scripts/run.mjs",
    }).candidateRoot,
    resolve("/srv/ephemeral-staging/runs/1-1/checkout"),
  );
  assert.throws(
    () =>
      assertControllerIsolation({
        controllerRoot: "/srv/ephemeral-staging/runs/1-1/checkout/controller",
        candidateRoot: "/srv/ephemeral-staging/runs/1-1/checkout",
      }),
    /di dalam direktori kandidat/,
  );
  assert.throws(
    () =>
      assertControllerIsolation({
        controllerRoot: "/opt/gemastik-ci/controller",
        candidateRoot: "/opt/gemastik-ci",
      }),
    /tidak boleh berada di dalam direktori/,
  );
  assert.throws(
    () =>
      assertControllerIsolation({
        controllerRoot: "/opt/gemastik-ci/controller",
        candidateRoot: "/srv/run/checkout",
        requestedPath: "/srv/run/checkout/scripts/x.mjs",
      }),
    /harus berada di direktori pengendali/,
  );
});

void test("github app token membuat JWT, meminta izin terbatas, dan mencabut token", async () => {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const jwt = createAppJwt({ appId: 10, privateKey: pem, nowSeconds: 1000 });
  const parts = jwt.split(".");
  assert.equal(parts.length, 3);
  const encodedPayload = parts[1];
  assert.ok(encodedPayload);
  const payload: unknown = JSON.parse(Buffer.from(encodedPayload, "base64url").toString("utf8"));
  assert.ok(isRecord(payload));
  assert.equal(payload["iss"], "10");
  const fake = fakeFetch((url, init) => {
    assert.match(url, /app\/installations\/20\/access_tokens$/);
    const headers = new Headers(init.headers);
    assert.match(headers.get("Authorization") ?? "", /^Bearer /);
    const body = parseBodyRecord(init);
    assert.deepEqual(body["permissions"], { actions: "read" });
    assert.deepEqual(body["repositories"], ["gemastik"]);
    return { status: 201, body: { token: "tok", expires_at: "2026-12-28T00:00:00Z" } };
  });
  const minted = await mintInstallationToken({
    fetchImpl: fake.fetchImpl,
    appId: 10,
    installationId: 20,
    privateKey: pem,
    repository: REPOSITORY,
    permissions: { actions: "read" },
    nowSeconds: 1000,
  });
  assert.equal(minted.token, "tok");
  await assert.rejects(
    mintInstallationToken({
      fetchImpl: fake.fetchImpl,
      appId: 10,
      installationId: 20,
      privateKey: pem,
      permissions: { actions: "admin" },
    }),
    /izin tidak diizinkan/,
  );
  const revoke = fakeFetch(() => ({ status: 204 }));
  assert.equal((await revokeToken({ fetchImpl: revoke.fetchImpl, token: "tok" })).revoked, true);
});

void test("CLI token App membaca permintaan dari stdin pada mode mint-stdin", () => {
  const script = fileURLToPath(new URL("../scripts/github-app-token.ts", import.meta.url));
  const result = spawnSync(process.execPath, [script, "--mint-stdin"], {
    input: "{tidak-json",
    encoding: "utf8",
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /bukan JSON valid/);
});

void test("jit runner hanya membuat konfigurasi bertanda label dan memverifikasi penghapusan", async () => {
  const generate = fakeFetch((url, init) => {
    assert.match(url, /actions\/runners\/generate-jitconfig$/);
    const body = parseBodyRecord(init);
    assert.equal(body["name"], "runner-1");
    assert.deepEqual(body["labels"], ["self-hosted", "unique-label"]);
    return {
      status: 201,
      body: {
        runner: {
          id: 9,
          name: "runner-1",
          labels: [{ name: "self-hosted" }, { name: "unique-label" }],
        },
        encoded_jit_config: "secret-config",
      },
    };
  });
  const result = await generateJitRunner({
    fetchImpl: generate.fetchImpl,
    token: "token",
    repository: REPOSITORY,
    expectedRepository: REPOSITORY,
    name: "runner-1",
    labels: ["self-hosted", "unique-label"],
  });
  assert.equal(result.runnerId, 9);
  assert.equal(result.encodedJitConfig, "secret-config");
  await assert.rejects(
    generateJitRunner({
      fetchImpl: generate.fetchImpl,
      token: "token",
      repository: "other/repo",
      expectedRepository: REPOSITORY,
      name: "runner-1",
      labels: ["self-hosted"],
    }),
    /tidak cocok/,
  );
  const list = fakeFetch(() => ({
    body: { total_count: 1, runners: [{ id: 8 }] },
  }));
  assert.equal(
    (
      await verifyRunnerRemoved({
        fetchImpl: list.fetchImpl,
        token: "token",
        repository: REPOSITORY,
        runnerId: 9,
      })
    ).removed,
    true,
  );
  const still = fakeFetch(() => ({
    body: { total_count: 1, runners: [{ id: 9 }] },
  }));
  await assert.rejects(
    verifyRunnerRemoved({
      fetchImpl: still.fetchImpl,
      token: "token",
      repository: REPOSITORY,
      runnerId: 9,
    }),
    /masih ada/,
  );
});

void test("postCommitStatus mengirim status ke SHA kandidat dan memvalidasi target URL", async () => {
  const fake = fakeFetch((url, init) => {
    assert.match(url, /repos\/gemastik2026\/gemastik\/statuses\/b{40}$/);
    const body = parseBodyRecord(init);
    assert.equal(body["state"], "success");
    assert.equal(body["context"], "nightly-validation");
    return { status: 201, body: { id: 77 } };
  });
  const result = await postCommitStatus({
    fetchImpl: fake.fetchImpl,
    token: "token",
    repository: REPOSITORY,
    sha: SHA_B,
    state: "success",
    context: "nightly-validation",
    description: "lulus",
    targetUrl: `https://github.com/${REPOSITORY}/actions/runs/1`,
  });
  assert.equal(result.id, 77);
  await assert.rejects(
    postCommitStatus({
      fetchImpl: fake.fetchImpl,
      token: "token",
      repository: REPOSITORY,
      sha: SHA_B,
      state: "success",
      context: "nightly-validation",
      description: "lulus",
      targetUrl: "http://insecure.invalid",
    }),
    /https/,
  );
});

void test("verifikasi status nightly menolak status, penerbit, dan target URL yang salah", async () => {
  const expected = {
    token: "token",
    apiUrl: "https://api.example",
    repository: REPOSITORY,
    candidateSha: SHA_B,
    expectedStatusId: 7,
    expectedPublisherUserId: 99,
    expectedTargetUrl: `https://github.com/${REPOSITORY}/actions/runs/100/attempts/1`,
  };
  const status = {
    id: 7,
    state: "success",
    context: "nightly-validation",
    target_url: expected.expectedTargetUrl,
    creator: { id: 99 },
  };
  const fetchWith = (entries: unknown[]) => () =>
    Promise.resolve({
      ok: true,
      status: 200,
      text: () => Promise.resolve(JSON.stringify(entries)),
    });
  const verified = await verifyNightlyStatus({
    ...expected,
    fetchImpl: fetchWith([status]),
  });
  assert.equal(verified.id, 7);
  await assert.rejects(
    verifyNightlyStatus({
      ...expected,
      fetchImpl: fetchWith([{ ...status, state: "failure" }]),
    }),
    /belum sukses/,
  );
  await assert.rejects(
    verifyNightlyStatus({
      ...expected,
      fetchImpl: fetchWith([{ ...status, creator: { id: 1 } }]),
    }),
    /Penerbit status tidak cocok/,
  );
  await assert.rejects(
    verifyNightlyStatus({
      ...expected,
      fetchImpl: fetchWith([{ ...status, target_url: "https://example.invalid/run" }]),
    }),
    /Target URL status/,
  );
  await assert.rejects(
    verifyNightlyStatus({
      ...expected,
      fetchImpl: fetchWith([{ ...status, id: 8 }, status]),
    }),
    /bukan milik percobaan ini/,
  );
});

void test("artefak contoh bukti run satu run valid", () => {
  const evidence = validRunEvidence();
  assert.equal(evidence.runId, RUN_ID);
  assert.equal(evidence.kind, "run-evidence");
  assert.equal(evidence.version, 2);
  const dir = mkdtempSync(join(tmpdir(), "infra-read-"));
  try {
    const file = join(dir, "x.json");
    writeFileSync(file, JSON.stringify(evidence));
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
    assert.ok(isRecord(parsed));
    assert.equal(parsed["kind"], "run-evidence");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
