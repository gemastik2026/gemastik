import assert from "node:assert/strict";
import test from "node:test";
import {
  ReconcileError,
  desiredRulesetsForScope,
  reconcilePublicRulesets,
  runReconcileCli,
} from "../scripts/reconcile-public-rulesets.ts";
import type {
  FetchLike,
  FetchResponse,
  ReconcilePublicRulesetsOptions,
} from "../scripts/reconcile-public-rulesets.ts";
import { isRecord } from "../scripts/lib/contracts.ts";

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

const REPO = "gemastik2026/gemastik";
const REPO_ID = 1279226035;
const PROMOTION_APP_ID = 6482088;
const PUBLISHER_APP_ID = 6482085;
const ACTIONS_APP_ID = 15368;
const TOKEN = "token-rahasia-jangan-tampil";
const BASE_URL = "http://fake.local";
const LEGACY_REVIEW_ID = 30091778;
const LEGACY_LINEAR_ID = 29568835;

interface FakeRequest {
  method: string;
  path: string;
  body: unknown;
}

function jsonResponse(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): FetchResponse {
  const normalized = new Map(
    Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]),
  );
  return {
    ok: status >= 200 && status < 300,
    status,
    text: () => Promise.resolve(body === undefined ? "" : JSON.stringify(body)),
    headers: { get: (name: string) => normalized.get(name.toLowerCase()) ?? null },
  };
}

function legacyReviewRules(): Array<Record<string, unknown>> {
  return [
    {
      type: "pull_request",
      parameters: {
        allowed_merge_methods: ["merge", "squash", "rebase"],
        dismiss_stale_reviews_on_push: true,
        require_code_owner_review: true,
        require_last_push_approval: false,
        required_approving_review_count: 1,
        required_review_thread_resolution: false,
      },
    },
    {
      type: "required_status_checks",
      parameters: {
        strict_required_status_checks_policy: true,
        do_not_enforce_on_create: false,
        required_status_checks: [
          { context: "pr-validation", integration_id: 999 },
          { context: "trusted-quality-policy", integration_id: 999 },
        ],
      },
    },
  ];
}

function legacyLinearRules(): Array<Record<string, unknown>> {
  return [
    ...legacyReviewRules(),
    { type: "required_linear_history" },
    { type: "deletion" },
    { type: "non_fast_forward" },
  ];
}

class FakeGithub {
  repoId = REPO_ID;
  defaultBranch = "main";
  rulesets = new Map<number, Record<string, unknown>>();
  requests: FakeRequest[] = [];
  nextId = 900001;
  writeCount = 0;
  failReadbackAfterWriteOnce = false;
  private readbackFailed = false;

  fetchImpl: FetchLike = (input, init) => Promise.resolve(this.respond(input, init));

  private respond(input: string, init: Parameters<FetchLike>[1]): FetchResponse {
    const url = new URL(input);
    const path = `${url.pathname}${url.search}`;
    const method = init?.method ?? "GET";
    const body =
      typeof init?.body === "string" && init.body.length > 0
        ? (JSON.parse(init.body) as unknown)
        : undefined;
    this.requests.push({ method, path, body });

    if (method === "GET" && url.pathname === `/repos/${REPO}`) {
      return jsonResponse(200, { id: this.repoId, default_branch: this.defaultBranch });
    }
    if (method === "GET" && url.pathname === `/repos/${REPO}/rulesets`) {
      return jsonResponse(
        200,
        [...this.rulesets.values()].map((ruleset) => ({
          id: ruleset["id"],
          name: ruleset["name"],
          target: ruleset["target"],
          source_type: ruleset["source_type"],
          source: ruleset["source"],
          enforcement: ruleset["enforcement"],
        })),
      );
    }
    const detailMatch = /^\/repos\/gemastik2026\/gemastik\/rulesets\/(\d+)$/.exec(url.pathname);
    if (method === "GET" && detailMatch) {
      if (this.failReadbackAfterWriteOnce && this.writeCount > 0 && !this.readbackFailed) {
        this.readbackFailed = true;
        return jsonResponse(500, { message: "readback gagal" });
      }
      const id = Number(detailMatch[1]);
      const ruleset = this.rulesets.get(id);
      if (!ruleset) return jsonResponse(404, { message: "not found" });
      return jsonResponse(200, ruleset);
    }
    if (method === "POST" && url.pathname === `/repos/${REPO}/rulesets`) {
      const payload = isRecord(body) ? body : {};
      const id = this.nextId;
      this.nextId += 1;
      const ruleset: Record<string, unknown> = {
        ...payload,
        id,
        source_type: "Repository",
        source: REPO,
      };
      this.rulesets.set(id, ruleset);
      this.writeCount += 1;
      return jsonResponse(201, ruleset);
    }
    if (method === "PUT" && detailMatch) {
      const id = Number(detailMatch[1]);
      const existing = this.rulesets.get(id);
      if (!existing) return jsonResponse(404, { message: "not found" });
      const payload = isRecord(body) ? body : {};
      const updated: Record<string, unknown> = {
        ...existing,
        ...payload,
        id,
        source_type: "Repository",
        source: REPO,
      };
      this.rulesets.set(id, updated);
      this.writeCount += 1;
      return jsonResponse(200, updated);
    }
    const branchMatch = /^\/repos\/gemastik2026\/gemastik\/rules\/branches\/([^/]+)$/.exec(
      url.pathname,
    );
    if (method === "GET" && branchMatch) {
      const branch = decodeURIComponent(branchMatch[1] ?? "");
      const effectiveRules: unknown[] = [];
      for (const ruleset of this.rulesets.values()) {
        if (ruleset["source_type"] !== "Repository" || ruleset["enforcement"] !== "active") {
          continue;
        }
        if (ruleset["target"] !== "branch") continue;
        const conditions = ruleset["conditions"];
        if (!isRecord(conditions) || !isRecord(conditions["ref_name"])) continue;
        const include = conditions["ref_name"]["include"];
        if (!isUnknownArray(include) || !include.includes(`refs/heads/${branch}`)) continue;
        const rules = ruleset["rules"];
        if (isUnknownArray(rules)) {
          const entries: unknown[] = rules;
          effectiveRules.push(...entries);
        }
      }
      return jsonResponse(200, effectiveRules);
    }
    return jsonResponse(404, { message: `tidak dikenal: ${method} ${url.pathname}` });
  }

  addLegacyRulesets(): void {
    this.addRuleset({
      id: LEGACY_REVIEW_ID,
      name: "Review CODEOWNERS untuk main",
      enforcement: "active",
      rules: legacyReviewRules(),
      bypassActors: [{ actor_id: 111, actor_type: "Integration", bypass_mode: "always" }],
      branch: "main",
    });
    this.addRuleset({
      id: LEGACY_LINEAR_ID,
      name: "Linear history and required pull requests",
      enforcement: "active",
      rules: legacyLinearRules(),
      bypassActors: [],
      branch: "main",
    });
  }

  addRuleset(options: {
    id: number;
    name: string;
    enforcement: string;
    rules: Array<Record<string, unknown>>;
    bypassActors?: Array<Record<string, unknown>>;
    branch?: string;
    conditions?: Record<string, unknown>;
    target?: string;
  }): void {
    const branch = options.branch ?? "main";
    this.rulesets.set(options.id, {
      id: options.id,
      name: options.name,
      target: options.target ?? "branch",
      source_type: "Repository",
      source: REPO,
      enforcement: options.enforcement,
      conditions: options.conditions ?? {
        ref_name: { include: [`refs/heads/${branch}`], exclude: [] },
      },
      bypass_actors: options.bypassActors ?? [],
      rules: options.rules,
    });
  }

  addDesiredRuleset(id: number, desired: Record<string, unknown>, enforcement?: string): void {
    const ruleset: Record<string, unknown> = {
      ...desired,
      id,
      source_type: "Repository",
      source: REPO,
    };
    if (enforcement !== undefined) ruleset["enforcement"] = enforcement;
    this.rulesets.set(id, ruleset);
  }

  clearRequests(): void {
    this.requests = [];
  }
}

function apps() {
  return {
    promotionAppId: PROMOTION_APP_ID,
    publisherAppId: PUBLISHER_APP_ID,
    actionsAppId: ACTIONS_APP_ID,
  };
}

function options(
  state: FakeGithub,
  overrides: Partial<ReconcilePublicRulesetsOptions> = {},
): ReconcilePublicRulesetsOptions {
  return {
    mode: "plan",
    token: TOKEN,
    repo: REPO,
    repoId: REPO_ID,
    scope: "main",
    ...apps(),
    baseUrl: BASE_URL,
    fetchImpl: state.fetchImpl,
    ...overrides,
  };
}

function driftState(): FakeGithub {
  const state = new FakeGithub();
  state.addRuleset({
    id: 400001,
    name: "Penulis main",
    enforcement: "active",
    rules: [{ type: "update" }],
    bypassActors: [],
  });
  state.addLegacyRulesets();
  return state;
}

function cliArgs(mode: string, confirm?: string): string[] {
  return [
    mode,
    "--repo",
    REPO,
    "--repo-id",
    String(REPO_ID),
    "--scope",
    "main",
    "--promotion-app-id",
    String(PROMOTION_APP_ID),
    "--publisher-app-id",
    String(PUBLISHER_APP_ID),
    "--actions-app-id",
    String(ACTIONS_APP_ID),
    ...(confirm === undefined ? [] : ["--confirm", confirm]),
  ];
}

function writeRequests(requests: readonly FakeRequest[]): FakeRequest[] {
  return requests.filter((entry) => entry.method !== "GET");
}

function requestTail(requests: readonly FakeRequest[]): string[] {
  const firstWrite = requests.findIndex((entry) => entry.method !== "GET");
  assert.notEqual(firstWrite, -1, "harus ada request tulis");
  return requests.slice(firstWrite).map((entry) => `${entry.method} ${entry.path}`);
}

function desiredRule(
  ruleset: Record<string, unknown>,
  type: string,
): Record<string, unknown> | undefined {
  const rules = ruleset["rules"];
  if (!isUnknownArray(rules)) return undefined;
  return rules.find(
    (entry): entry is Record<string, unknown> => isRecord(entry) && entry["type"] === type,
  );
}

function planOperations(output: Record<string, unknown>): Array<Record<string, unknown>> {
  const raw = output["operations"];
  assert.ok(isUnknownArray(raw));
  const operations: Array<Record<string, unknown>> = [];
  for (const entry of raw) {
    assert.ok(isRecord(entry));
    operations.push(entry);
  }
  return operations;
}

function arrayField(record: Record<string, unknown> | undefined, field: string): unknown[] {
  assert.ok(record);
  const value = record[field];
  assert.ok(isUnknownArray(value));
  return value;
}

void test("plan membuat/update desired dan disable legacy secara deterministik tanpa write", async () => {
  const state = driftState();
  const first = await reconcilePublicRulesets(options(state));
  const second = await reconcilePublicRulesets(options(state));
  assert.equal(first.exitCode, 0);
  assert.equal(first.output["scope"], "main");
  assert.equal(first.output["repo"], REPO);
  assert.equal(first.output["repoId"], REPO_ID);
  assert.equal(first.output["drift"], true);
  const operations = planOperations(first.output);
  assert.deepEqual(
    operations.map((operation) => [operation["action"], operation["name"], operation["id"]]),
    [
      ["update", "Penulis main", 400001],
      ["create", "Integritas main", undefined],
      ["disable", "Review CODEOWNERS untuk main", LEGACY_REVIEW_ID],
      ["disable", "Linear history and required pull requests", LEGACY_LINEAR_ID],
    ],
  );
  assert.deepEqual(operations[0]?.["changes"], ["bypass_actors"]);
  assert.equal(operations[1]?.["changes"], undefined);
  assert.deepEqual(operations[2]?.["changes"], ["enforcement"]);
  assert.deepEqual(operations[3]?.["changes"], ["enforcement"]);
  const digest = first.output["digest"];
  assert.match(String(digest), /^[0-9a-f]{64}$/);
  assert.equal(second.output["digest"], digest);
  assert.equal(second.output["drift"], true);
  assert.equal(writeRequests(state.requests).length, 0);
});

void test("apply tanpa confirm atau confirm salah ditolak exit 2 tanpa write", async () => {
  const state = driftState();
  const plan = await reconcilePublicRulesets(options(state));
  state.clearRequests();
  const logs: string[] = [];
  const withoutConfirm = await runReconcileCli(cliArgs("apply"), {
    env: { GH_TOKEN: TOKEN },
    fetchImpl: state.fetchImpl,
    baseUrl: BASE_URL,
    stdout: (text) => logs.push(text),
    stderr: (text) => logs.push(text),
  });
  assert.equal(withoutConfirm, 2);
  assert.equal(state.requests.length, 0);
  assert.equal(writeRequests(state.requests).length, 0);
  assert.equal(logs.join("").includes(TOKEN), false);

  const wrongConfirm = await runReconcileCli(cliArgs("apply", "0".repeat(64)), {
    env: { GH_TOKEN: TOKEN },
    fetchImpl: state.fetchImpl,
    baseUrl: BASE_URL,
    stdout: (text) => logs.push(text),
    stderr: (text) => logs.push(text),
  });
  assert.equal(wrongConfirm, 2);
  assert.equal(writeRequests(state.requests).length, 0);
  assert.equal(logs.join("").includes(TOKEN), false);
  assert.equal(arrayField(state.rulesets.get(400001), "bypass_actors").length, 0);
  assert.notEqual(plan.output["digest"], undefined);
});

void test("apply sukses menjalankan create/update, readback, disable legacy berurutan, dan readback final", async () => {
  const state = driftState();
  const plan = await reconcilePublicRulesets(options(state));
  const digest = String(plan.output["digest"]);
  state.clearRequests();
  const result = await reconcilePublicRulesets(options(state, { mode: "apply", confirm: digest }));
  assert.equal(result.exitCode, 0);
  assert.equal(result.output["applied"], true);
  assert.deepEqual(requestTail(state.requests), [
    "PUT /repos/gemastik2026/gemastik/rulesets/400001",
    "POST /repos/gemastik2026/gemastik/rulesets",
    "GET /repos/gemastik2026/gemastik/rulesets/400001",
    "GET /repos/gemastik2026/gemastik/rulesets/900001",
    "GET /repos/gemastik2026/gemastik/rules/branches/main",
    `PUT /repos/gemastik2026/gemastik/rulesets/${String(LEGACY_REVIEW_ID)}`,
    `GET /repos/gemastik2026/gemastik/rulesets/${String(LEGACY_REVIEW_ID)}`,
    `PUT /repos/gemastik2026/gemastik/rulesets/${String(LEGACY_LINEAR_ID)}`,
    `GET /repos/gemastik2026/gemastik/rulesets/${String(LEGACY_LINEAR_ID)}`,
    "GET /repos/gemastik2026/gemastik/rules/branches/main",
  ]);
  const disableReview = state.requests.find(
    (entry) =>
      entry.method === "PUT" && entry.path.endsWith(`/rulesets/${String(LEGACY_REVIEW_ID)}`),
  );
  assert.ok(disableReview);
  const reviewBody = disableReview.body;
  assert.ok(isRecord(reviewBody));
  assert.equal(reviewBody["enforcement"], "disabled");
  assert.deepEqual(reviewBody["rules"], legacyReviewRules());
  assert.deepEqual(reviewBody["bypass_actors"], [
    { actor_id: 111, actor_type: "Integration", bypass_mode: "always" },
  ]);
  assert.equal(state.rulesets.get(LEGACY_REVIEW_ID)?.["enforcement"], "disabled");
  assert.equal(state.rulesets.get(LEGACY_LINEAR_ID)?.["enforcement"], "disabled");
  assert.equal(arrayField(state.rulesets.get(400001), "bypass_actors").length, 1);
});

void test("drift setelah plan membuat apply confirm lama ditolak exit 2 tanpa write", async () => {
  const state = driftState();
  const plan = await reconcilePublicRulesets(options(state));
  const oldDigest = String(plan.output["digest"]);
  const review = state.rulesets.get(LEGACY_REVIEW_ID);
  assert.ok(review);
  review["enforcement"] = "disabled";
  state.clearRequests();
  await assert.rejects(
    () => reconcilePublicRulesets(options(state, { mode: "apply", confirm: oldDigest })),
    (error: unknown) => error instanceof ReconcileError && error.exitCode === 2,
  );
  assert.equal(writeRequests(state.requests).length, 0);
  assert.equal(arrayField(state.rulesets.get(400001), "bypass_actors").length, 0);
  assert.equal(state.rulesets.has(900001), false);
  assert.equal(state.rulesets.get(LEGACY_LINEAR_ID)?.["enforcement"], "active");
});

void test("readback desired gagal sebelum disable harus exit 1 dan legacy tidak di-disable", async () => {
  const state = driftState();
  const plan = await reconcilePublicRulesets(options(state));
  const digest = String(plan.output["digest"]);
  state.clearRequests();
  state.failReadbackAfterWriteOnce = true;
  await assert.rejects(
    () => reconcilePublicRulesets(options(state, { mode: "apply", confirm: digest })),
    (error: unknown) => error instanceof ReconcileError && error.exitCode === 1,
  );
  const legacyWrites = state.requests.filter(
    (entry) =>
      entry.method === "PUT" &&
      (entry.path.endsWith(`/rulesets/${String(LEGACY_REVIEW_ID)}`) ||
        entry.path.endsWith(`/rulesets/${String(LEGACY_LINEAR_ID)}`)),
  );
  assert.equal(legacyWrites.length, 0);
  assert.equal(state.rulesets.get(LEGACY_REVIEW_ID)?.["enforcement"], "active");
  assert.equal(state.rulesets.get(LEGACY_LINEAR_ID)?.["enforcement"], "active");
});

void test("retry parsial hanya memuat sisa operasi dan apply dengan digest baru berhasil", async () => {
  const state = new FakeGithub();
  const mainDesired = desiredRulesetsForScope("main", apps());
  const penulis = mainDesired.find((entry) => entry["name"] === "Penulis main");
  const integritas = mainDesired.find((entry) => entry["name"] === "Integritas main");
  assert.ok(penulis);
  assert.ok(integritas);
  state.addDesiredRuleset(400001, penulis);
  state.addDesiredRuleset(400002, integritas, "evaluate");
  state.addLegacyRulesets();
  const review = state.rulesets.get(LEGACY_REVIEW_ID);
  assert.ok(review);
  review["enforcement"] = "disabled";
  state.clearRequests();

  const partialPlan = await reconcilePublicRulesets(options(state));
  const operations = planOperations(partialPlan.output);
  assert.deepEqual(
    operations.map((operation) => [operation["action"], operation["name"], operation["id"]]),
    [
      ["update", "Integritas main", 400002],
      ["disable", "Linear history and required pull requests", LEGACY_LINEAR_ID],
    ],
  );
  const digest = String(partialPlan.output["digest"]);
  state.clearRequests();
  const applied = await reconcilePublicRulesets(options(state, { mode: "apply", confirm: digest }));
  assert.equal(applied.exitCode, 0);
  assert.equal(
    state.requests.some(
      (entry) =>
        entry.method === "PUT" && entry.path.endsWith(`/rulesets/${String(LEGACY_REVIEW_ID)}`),
    ),
    false,
  );
  assert.equal(state.rulesets.get(400002)?.["enforcement"], "active");
  assert.equal(state.rulesets.get(LEGACY_LINEAR_ID)?.["enforcement"], "disabled");
});

void test("repository id atau default branch mismatch gagal sebelum mutasi", async () => {
  const wrongId = new FakeGithub();
  wrongId.repoId = 999;
  await assert.rejects(
    () => reconcilePublicRulesets(options(wrongId)),
    (error: unknown) =>
      error instanceof ReconcileError &&
      error.exitCode === 1 &&
      /ID repositori tidak cocok/.test(error.message),
  );
  assert.equal(wrongId.requests.length, 1);
  assert.equal(writeRequests(wrongId.requests).length, 0);

  const wrongBranch = new FakeGithub();
  wrongBranch.defaultBranch = "develop";
  await assert.rejects(
    () => reconcilePublicRulesets(options(wrongBranch)),
    (error: unknown) =>
      error instanceof ReconcileError &&
      error.exitCode === 1 &&
      /Default branch repositori/.test(error.message),
  );
  assert.equal(writeRequests(wrongBranch.requests).length, 0);
});

void test("verify drift exit 1 dan no drift exit 0 tanpa write", async () => {
  const state = driftState();
  const drift = await reconcilePublicRulesets(options(state, { mode: "verify" }));
  assert.equal(drift.exitCode, 1);
  assert.equal(drift.output["drift"], true);
  assert.equal(writeRequests(state.requests).length, 0);

  const digest = String(drift.output["digest"]);
  await reconcilePublicRulesets(options(state, { mode: "apply", confirm: digest }));
  state.clearRequests();
  const clean = await reconcilePublicRulesets(options(state, { mode: "verify" }));
  assert.equal(clean.exitCode, 0);
  assert.equal(clean.output["drift"], false);
  assert.deepEqual(clean.output["operations"], []);
  assert.equal(writeRequests(state.requests).length, 0);
});

void test("payload desired main tanpa PR rule dan staging memuat status checks serta CODEOWNERS", () => {
  const main = desiredRulesetsForScope("main", apps());
  assert.deepEqual(
    main.map((entry) => entry["name"]),
    ["Penulis main", "Integritas main"],
  );
  const mainIntegrity = main.find((entry) => entry["name"] === "Integritas main");
  assert.ok(mainIntegrity);
  assert.equal(desiredRule(mainIntegrity, "pull_request"), undefined);
  const mainStatus = desiredRule(mainIntegrity, "required_status_checks");
  assert.ok(mainStatus);
  const mainParameters = mainStatus["parameters"];
  assert.ok(isRecord(mainParameters));
  assert.equal(mainParameters["strict_required_status_checks_policy"], false);
  assert.deepEqual(mainParameters["required_status_checks"], [
    { context: "nightly-validation", integration_id: PUBLISHER_APP_ID },
  ]);

  const staging = desiredRulesetsForScope("staging", apps());
  assert.equal(staging.length, 1);
  const stagingRuleset = staging[0];
  assert.ok(stagingRuleset);
  const stagingStatus = desiredRule(stagingRuleset, "required_status_checks");
  assert.ok(stagingStatus);
  const stagingParameters = stagingStatus["parameters"];
  assert.ok(isRecord(stagingParameters));
  const stagingChecks = stagingParameters["required_status_checks"];
  assert.ok(isUnknownArray(stagingChecks));
  assert.deepEqual(stagingChecks, [{ context: "pr-validation", integration_id: ACTIONS_APP_ID }]);
  const stagingPullRequest = desiredRule(stagingRuleset, "pull_request");
  assert.ok(stagingPullRequest);
  const stagingPullRequestParameters = stagingPullRequest["parameters"];
  assert.ok(isRecord(stagingPullRequestParameters));
  assert.equal(stagingPullRequestParameters["require_code_owner_review"], false);
  assert.equal(stagingPullRequestParameters["allowed_merge_methods"] instanceof Array, true);
  assert.deepEqual(stagingPullRequestParameters["allowed_merge_methods"], ["rebase"]);
  assert.equal(stagingParameters["strict_required_status_checks_policy"], true);
});

void test("normalisasi field server require_extra_approval_for_unattributed_changes tidak menimbulkan drift", async () => {
  const state = new FakeGithub();
  const desired = desiredRulesetsForScope("staging", apps());
  const staging = structuredClone(desired[0]);
  assert.ok(staging);
  const rules = staging["rules"];
  assert.ok(isUnknownArray(rules));
  let hasExtraField = false;
  for (const rule of rules) {
    if (!isRecord(rule) || rule["type"] !== "pull_request") continue;
    const parameters = rule["parameters"];
    assert.ok(isRecord(parameters));
    parameters["require_extra_approval_for_unattributed_changes"] = true;
    hasExtraField = true;
  }
  assert.equal(hasExtraField, true);
  state.addDesiredRuleset(31102002, staging);
  const plan = await reconcilePublicRulesets(options(state, { scope: "staging" }));
  assert.equal(plan.exitCode, 0);
  assert.equal(plan.output["drift"], false);
  assert.deepEqual(plan.output["operations"], []);
  const verified = await reconcilePublicRulesets(
    options(state, { scope: "staging", mode: "verify" }),
  );
  assert.equal(verified.exitCode, 0);
});

void test("readback staging menolak required check tambahan dan perubah tetap tidak di-disable", async () => {
  const state = new FakeGithub();
  state.addRuleset({
    id: 500001,
    name: "Legacy staging check",
    enforcement: "active",
    branch: "staging",
    rules: [
      {
        type: "required_status_checks",
        parameters: {
          strict_required_status_checks_policy: true,
          do_not_enforce_on_create: false,
          required_status_checks: [
            { context: "trusted-quality-policy", integration_id: ACTIONS_APP_ID },
          ],
        },
      },
    ],
  });
  const plan = await reconcilePublicRulesets(options(state, { scope: "staging" }));
  const digest = String(plan.output["digest"]);
  await assert.rejects(
    () =>
      reconcilePublicRulesets(options(state, { scope: "staging", mode: "apply", confirm: digest })),
    (error: unknown) =>
      error instanceof ReconcileError &&
      error.exitCode === 1 &&
      /trusted-quality-policy|terlarang/.test(error.message),
  );
});

void test("readback staging menolak require_code_owner_review true", async () => {
  const state = new FakeGithub();
  state.addRuleset({
    id: 500002,
    name: "Legacy staging PR",
    enforcement: "active",
    branch: "staging",
    rules: [
      {
        type: "pull_request",
        parameters: {
          allowed_merge_methods: ["rebase"],
          dismiss_stale_reviews_on_push: true,
          require_code_owner_review: true,
          require_last_push_approval: false,
          required_approving_review_count: 0,
          required_review_thread_resolution: false,
        },
      },
    ],
  });
  const plan = await reconcilePublicRulesets(options(state, { scope: "staging" }));
  const digest = String(plan.output["digest"]);
  await assert.rejects(
    () =>
      reconcilePublicRulesets(options(state, { scope: "staging", mode: "apply", confirm: digest })),
    (error: unknown) =>
      error instanceof ReconcileError &&
      error.exitCode === 1 &&
      /require_code_owner_review false/.test(error.message),
  );
});

void test("readback final main menolak status check legacy pr-validation atau trusted-quality-policy aktif kembali", async () => {
  for (const forbiddenContext of ["trusted-quality-policy", "pr-validation"] as const) {
    const state = driftState();
    state.addRuleset({
      id: 500003,
      name: "Legacy main check",
      enforcement: "active",
      branch: "main",
      rules: [
        {
          type: "required_status_checks",
          parameters: {
            strict_required_status_checks_policy: true,
            do_not_enforce_on_create: false,
            required_status_checks: [{ context: forbiddenContext, integration_id: ACTIONS_APP_ID }],
          },
        },
      ],
    });
    const plan = await reconcilePublicRulesets(options(state));
    const digest = String(plan.output["digest"]);
    await assert.rejects(
      () => reconcilePublicRulesets(options(state, { mode: "apply", confirm: digest })),
      (error: unknown) =>
        error instanceof ReconcileError &&
        error.exitCode === 1 &&
        error.message.includes(`legacy ${forbiddenContext}`),
    );
  }
});

void test("CLI menolak token kosong dan argumen tak dikenal dengan exit 2 tanpa request", async () => {
  const state = new FakeGithub();
  const logs: string[] = [];
  const noToken = await runReconcileCli(cliArgs("plan"), {
    env: {},
    fetchImpl: state.fetchImpl,
    baseUrl: BASE_URL,
    stdout: (text) => logs.push(text),
    stderr: (text) => logs.push(text),
  });
  assert.equal(noToken, 2);
  assert.match(logs.join(""), /GH_TOKEN/);
  assert.equal(state.requests.length, 0);

  logs.length = 0;
  const unknown = await runReconcileCli([...cliArgs("plan"), "--unknown", "x"], {
    env: { GH_TOKEN: TOKEN },
    fetchImpl: state.fetchImpl,
    baseUrl: BASE_URL,
    stdout: (text) => logs.push(text),
    stderr: (text) => logs.push(text),
  });
  assert.equal(unknown, 2);
  assert.match(logs.join(""), /Argumen tidak dikenal/);
  assert.equal(logs.join("").includes(TOKEN), false);
  assert.equal(state.requests.length, 0);
});
