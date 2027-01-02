import { createHash } from "node:crypto";
import { resolve } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import {
  isRecord,
  parseArgs,
  requireArg,
  requireChoice,
  requirePositiveInteger,
  requireRepository,
} from "./lib/contracts.ts";
import { publicRulesets } from "./public-rulesets.ts";

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

const SCOPES = ["main", "staging"] as const;
type Scope = (typeof SCOPES)[number];
const MODES = ["plan", "apply", "verify"] as const;
type Mode = (typeof MODES)[number];
const EXPECTED_DEFAULT_BRANCH = "main";
const STAGING_RULESET_NAME = "Integritas staging";
const MAIN_DESIRED_NAMES = ["Penulis main", "Integritas main"] as const;
const LEGACY_RULESETS = [
  { id: 30091778, name: "Review CODEOWNERS untuk main" },
  { id: 29568835, name: "Linear history and required pull requests" },
] as const;
const DISABLE_ORDER: readonly number[] = [30091778, 29568835];

export class ReconcileError extends Error {
  readonly exitCode: number;

  constructor(exitCode: number, message: string) {
    super(message);
    this.name = "ReconcileError";
    this.exitCode = exitCode;
  }
}

export interface FetchResponse {
  readonly ok: boolean;
  readonly status: number;
  text(): Promise<string>;
  readonly headers?: { get(name: string): string | null } | undefined;
}

export type FetchLike = (url: string, init?: RequestInit) => Promise<FetchResponse>;

export interface GithubResponse {
  status: number;
  data: unknown;
  headers: { get(name: string): string | null };
}

export interface GithubRequestOptions {
  fetchImpl?: FetchLike | null | undefined;
  token: string;
  baseUrl?: string | undefined;
  method?: string | undefined;
  path: string;
  body?: unknown;
}

export interface ReconcilePlanOperation {
  action: "create" | "update" | "disable";
  name: string;
  id?: number | undefined;
  changes?: string[] | undefined;
}

export interface ReconcilePlan {
  scope: Scope;
  repo: string;
  repoId: number;
  digest: string;
  operations: ReconcilePlanOperation[];
  drift: boolean;
}

export interface ReconcilePublicRulesetsResult {
  exitCode: number;
  output: Record<string, unknown>;
}

export interface ReconcilePublicRulesetsOptions {
  mode: unknown;
  token?: unknown;
  repo: unknown;
  repoId: unknown;
  scope: unknown;
  promotionAppId: unknown;
  publisherAppId: unknown;
  actionsAppId: unknown;
  confirm?: unknown;
  baseUrl?: unknown;
  fetchImpl?: FetchLike | null | undefined;
}

interface InternalPlan {
  plan: ReconcilePlan;
  desiredRawByName: Map<string, unknown>;
  desiredNormalized: ReturnType<typeof normalizeRuleset>[];
  desiredIds: Map<string, number>;
  legacyLiveById: Map<number, Record<string, unknown>>;
}

interface EffectiveStatusCheck {
  context: string;
  integrationId: number | null;
  strict: boolean | null;
}

interface EffectiveRules {
  rules: Array<{ type: string; parameters: Record<string, unknown> | null }>;
  statusChecks: EffectiveStatusCheck[];
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  return "Kesalahan tidak diketahui";
}

function compareStrings(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function reject(exitCode: 1 | 2, message: string): never {
  throw new ReconcileError(exitCode, message);
}

function parseArgument<T>(callback: () => T): T {
  try {
    return callback();
  } catch (error) {
    if (error instanceof ReconcileError) throw error;
    reject(2, errorMessage(error));
  }
}

function positiveInteger(value: unknown, label: string): number {
  return parseArgument(() => requirePositiveInteger(value, label));
}

function requireApiString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    reject(1, `Respons GitHub tidak valid: ${label} wajib string`);
  }
  return value;
}

function requireApiPositiveInteger(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    reject(1, `Respons GitHub tidak valid: ${label} wajib bilangan bulat positif`);
  }
  return value;
}

function requireApiRecord(value: unknown, label: string): Record<string, unknown> {
  if (!isRecord(value)) reject(1, `Respons GitHub tidak valid: ${label} wajib objek`);
  return value;
}

function requireStringArray(value: unknown, label: string): string[] {
  if (!isUnknownArray(value)) {
    reject(1, `Respons GitHub tidak valid: ${label} wajib larik`);
  }
  return value.map((entry) => {
    if (typeof entry !== "string") {
      reject(1, `Respons GitHub tidak valid: ${label} wajib berisi string`);
    }
    return entry;
  });
}

export function stableStringify(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "string" || typeof value === "boolean") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) reject(1, "Nilai numerik tidak valid pada JSON kanonik");
    return JSON.stringify(value);
  }
  if (isUnknownArray(value)) {
    return `[${value
      .map((entry) => (entry === undefined ? "null" : stableStringify(entry)))
      .join(",")}]`;
  }
  if (isRecord(value)) {
    const entries = Object.entries(value)
      .filter(([, entry]) => entry !== undefined)
      .sort(([left], [right]) => compareStrings(left, right));
    return `{${entries
      .map(([key, entry]) => `${JSON.stringify(key)}:${stableStringify(entry)}`)
      .join(",")}}`;
  }
  reject(1, "Nilai tidak didukung pada JSON kanonik");
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function normalizeComparisonValue(value: unknown): unknown {
  if (value === null) return null;
  if (typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) reject(1, "Nilai numerik ruleset tidak valid");
    return value;
  }
  if (isUnknownArray(value)) {
    return value
      .map((entry) => normalizeComparisonValue(entry))
      .sort((left, right) => compareStrings(stableStringify(left), stableStringify(right)));
  }
  if (isRecord(value)) {
    const entries = Object.entries(value)
      .filter(([, entry]) => entry !== undefined)
      .sort(([left], [right]) => compareStrings(left, right))
      .map(([key, entry]) => [key, normalizeComparisonValue(entry)] as const);
    return Object.fromEntries(entries);
  }
  reject(1, "Nilai ruleset tidak didukung");
}

function normalizeConditions(raw: unknown, label: string): Record<string, unknown> {
  const conditions = requireApiRecord(raw, `${label}.conditions`);
  const refName = requireApiRecord(conditions["ref_name"], `${label}.conditions.ref_name`);
  const include = requireStringArray(
    refName["include"],
    `${label}.conditions.ref_name.include`,
  ).sort(compareStrings);
  const exclude = (
    refName["exclude"] === undefined
      ? []
      : requireStringArray(refName["exclude"], `${label}.conditions.ref_name.exclude`)
  ).sort(compareStrings);
  return { ref_name: { include, exclude } };
}

function normalizeBypassActors(raw: unknown, label: string): Array<Record<string, unknown>> {
  if (raw === undefined) return [];
  if (!isUnknownArray(raw)) {
    reject(1, `Respons GitHub tidak valid: ${label}.bypass_actors wajib larik`);
  }
  const actors = raw.map((entry, index) => {
    const actor = requireApiRecord(entry, `${label}.bypass_actors[${String(index)}]`);
    return {
      actor_id: requireApiPositiveInteger(
        actor["actor_id"],
        `${label}.bypass_actors[${String(index)}].actor_id`,
      ),
      actor_type: requireApiString(
        actor["actor_type"],
        `${label}.bypass_actors[${String(index)}].actor_type`,
      ),
      bypass_mode: requireApiString(
        actor["bypass_mode"],
        `${label}.bypass_actors[${String(index)}].bypass_mode`,
      ),
    };
  });
  return actors.sort((left, right) =>
    compareStrings(stableStringify(left), stableStringify(right)),
  );
}

function normalizeRules(raw: unknown, label: string): Array<Record<string, unknown>> {
  if (raw === undefined) return [];
  if (!isUnknownArray(raw)) {
    reject(1, `Respons GitHub tidak valid: ${label}.rules wajib larik`);
  }
  const rules = raw.map((entry, index) => {
    const ruleLabel = `${label}.rules[${String(index)}]`;
    const rule = requireApiRecord(entry, ruleLabel);
    const type = requireApiString(rule["type"], `${ruleLabel}.type`);
    const rawParameters = rule["parameters"];
    if (rawParameters === undefined || rawParameters === null) return { type };
    const parameters = requireApiRecord(rawParameters, `${ruleLabel}.parameters`);
    const normalizedParameters = normalizeComparisonValue(parameters);
    if (!isRecord(normalizedParameters)) {
      reject(1, `Respons GitHub tidak valid: ${ruleLabel}.parameters wajib objek`);
    }
    if (
      type === "pull_request" &&
      normalizedParameters["require_extra_approval_for_unattributed_changes"] === true
    ) {
      delete normalizedParameters["require_extra_approval_for_unattributed_changes"];
    }
    if (type === "pull_request") {
      const reviewers = normalizedParameters["required_reviewers"];
      if (Array.isArray(reviewers) && reviewers.length === 0) {
        delete normalizedParameters["required_reviewers"];
      }
      const dismissal = normalizedParameters["dismissal_restriction"];
      if (
        isRecord(dismissal) &&
        dismissal["enabled"] === false &&
        Array.isArray(dismissal["allowed_actors"]) &&
        dismissal["allowed_actors"].length === 0
      ) {
        delete normalizedParameters["dismissal_restriction"];
      }
    }
    if (Object.keys(normalizedParameters).length === 0) return { type };
    return { type, parameters: normalizedParameters };
  });
  return rules.sort((left, right) => compareStrings(stableStringify(left), stableStringify(right)));
}

function normalizeRuleset(raw: unknown, label: string): Record<string, unknown> & { name: string } {
  const ruleset = requireApiRecord(raw, label);
  const name = requireApiString(ruleset["name"], `${label}.name`);
  const target = requireApiString(ruleset["target"], `${label}.target`);
  const enforcement = requireApiString(ruleset["enforcement"], `${label}.enforcement`);
  return {
    name,
    target,
    enforcement,
    conditions: normalizeConditions(ruleset["conditions"], label),
    bypass_actors: normalizeBypassActors(ruleset["bypass_actors"], label),
    rules: normalizeRules(ruleset["rules"], label),
  };
}

function changedFields(live: Record<string, unknown>, desired: Record<string, unknown>): string[] {
  return ["name", "target", "enforcement", "conditions", "bypass_actors", "rules"]
    .filter((field) => stableStringify(live[field]) !== stableStringify(desired[field]))
    .sort(compareStrings);
}

function desiredNamesForScope(scope: Scope): readonly string[] {
  return scope === "staging" ? [STAGING_RULESET_NAME] : MAIN_DESIRED_NAMES;
}

function validatedApps(options: {
  promotionAppId: unknown;
  publisherAppId: unknown;
  actionsAppId: unknown;
}): { promotionAppId: number; publisherAppId: number; actionsAppId: number } {
  return {
    promotionAppId: positiveInteger(options.promotionAppId, "promotion_app_id"),
    publisherAppId: positiveInteger(options.publisherAppId, "publisher_app_id"),
    actionsAppId: positiveInteger(options.actionsAppId, "actions_app_id"),
  };
}

function validatedPublicRulesets(
  scope: Scope,
  apps: { promotionAppId: number; publisherAppId: number; actionsAppId: number },
): Array<{ name: string; payload: Record<string, unknown> }> {
  let rulesets: ReturnType<typeof publicRulesets>;
  try {
    rulesets = publicRulesets(apps);
  } catch (error) {
    reject(2, errorMessage(error));
  }
  const names = desiredNamesForScope(scope);
  return rulesets
    .filter((ruleset) => names.includes(ruleset.name))
    .map((ruleset) => {
      normalizeRuleset(ruleset, `desired ${ruleset.name}`);
      return { name: ruleset.name, payload: { ...ruleset } };
    });
}

export function desiredRulesetsForScope(
  scopeInput: unknown,
  apps: { promotionAppId: unknown; publisherAppId: unknown; actionsAppId: unknown },
): Record<string, unknown>[] {
  const scope = parseArgument(() => requireChoice(scopeInput, SCOPES, "scope"));
  const validated = validatedApps(apps);
  const desired = validatedPublicRulesets(scope, validated);
  return desired.map((entry) => normalizeRuleset(entry.payload, `desired ${entry.name}`));
}

function validateBaseUrl(value: unknown): string {
  const raw = value === undefined || value === null ? "https://api.github.com" : value;
  if (typeof raw !== "string" || raw.length === 0) {
    reject(2, "baseUrl wajib string yang valid");
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    reject(2, "baseUrl tidak valid");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    reject(2, "baseUrl wajib memakai http atau https");
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    reject(2, "baseUrl tidak boleh memuat kredensial, query, atau hash");
  }
  return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`;
}

function requireToken(value: unknown): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    reject(2, "GH_TOKEN wajib diisi untuk plan/apply/verify");
  }
  const token = value.trim();
  if (/[\r\n]/.test(token)) reject(2, "GH_TOKEN tidak valid");
  return token;
}

function requireFetch(fetchImpl: FetchLike | null | undefined): FetchLike {
  const fetcher = fetchImpl ?? globalThis.fetch;
  if (typeof fetcher !== "function") reject(1, "fetch tidak tersedia");
  return fetcher;
}

function requestLabel(path: string): string {
  if (path.startsWith("http://") || path.startsWith("https://")) {
    try {
      const url = new URL(path);
      return `${url.origin}${url.pathname}`;
    } catch {
      return "url tidak valid";
    }
  }
  const queryIndex = path.indexOf("?");
  return queryIndex >= 0 ? path.slice(0, queryIndex) : path;
}

export async function githubRequest(options: GithubRequestOptions): Promise<GithubResponse> {
  const fetcher = requireFetch(options.fetchImpl);
  const baseUrl = validateBaseUrl(options.baseUrl);
  const method = options.method ?? "GET";
  const url =
    options.path.startsWith("http://") || options.path.startsWith("https://")
      ? options.path
      : `${baseUrl}${options.path}`;
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    Authorization: `Bearer ${options.token}`,
    "X-GitHub-Api-Version": "2022-11-28",
  };
  const init: RequestInit = { method, headers };
  if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(options.body);
  }
  let response: FetchResponse;
  try {
    response = await fetcher(url, init);
  } catch {
    reject(1, `Permintaan GitHub ${method} ${requestLabel(options.path)} gagal`);
  }
  let text: string;
  try {
    text = await response.text();
  } catch {
    reject(1, `Respons GitHub ${method} ${requestLabel(options.path)} tidak dapat dibaca`);
  }
  if (!response.ok) {
    reject(
      1,
      `GitHub API ${method} ${requestLabel(options.path)} gagal dengan status HTTP ${String(response.status)}`,
    );
  }
  let data: unknown = null;
  if (text.trim().length > 0) {
    try {
      data = JSON.parse(text);
    } catch {
      reject(1, `Respons GitHub ${method} ${requestLabel(options.path)} bukan JSON valid`);
    }
  }
  const responseHeaders = response.headers;
  return {
    status: response.status,
    data,
    headers: responseHeaders ?? { get: () => null },
  };
}

function nextLinkFromHeader(linkHeader: string | null): string | null {
  if (!linkHeader) return null;
  for (const part of linkHeader.split(",")) {
    const match = /<([^>]+)>\s*;\s*rel="next"/.exec(part.trim());
    if (match?.[1]) return match[1];
  }
  return null;
}

async function listRulesets(options: {
  repo: string;
  token: string;
  baseUrl: string;
  fetchImpl: FetchLike;
}): Promise<Record<string, unknown>[]> {
  const results: Record<string, unknown>[] = [];
  let nextPath: string | null =
    `/repos/${options.repo}/rulesets?per_page=100&includes_parents=true`;
  let page = 1;
  while (nextPath !== null) {
    if (page > 100) reject(1, "Paginasi ruleset GitHub melebihi batas");
    const response = await githubRequest({
      fetchImpl: options.fetchImpl,
      token: options.token,
      baseUrl: options.baseUrl,
      path: nextPath,
    });
    if (!isUnknownArray(response.data)) {
      reject(1, "Respons daftar ruleset GitHub tidak valid");
    }
    for (const entry of response.data) {
      results.push(requireApiRecord(entry, "daftar ruleset"));
    }
    const nextFromLink = nextLinkFromHeader(response.headers.get("link"));
    if (nextFromLink) {
      nextPath = nextFromLink;
    } else if (response.data.length === 100) {
      page += 1;
      nextPath = `/repos/${options.repo}/rulesets?per_page=100&includes_parents=true&page=${String(page)}`;
    } else {
      nextPath = null;
    }
  }
  return results;
}

function rulesetTargetsBranch(detail: Record<string, unknown>, branch: string): boolean {
  if (detail["target"] !== "branch") return false;
  if (!isRecord(detail["conditions"])) return false;
  const refName = detail["conditions"]["ref_name"];
  if (!isRecord(refName) || !isUnknownArray(refName["include"])) return false;
  return refName["include"].some(
    (entry) =>
      typeof entry === "string" &&
      (entry === `refs/heads/${branch}` ||
        (entry === "~DEFAULT_BRANCH" && branch === EXPECTED_DEFAULT_BRANCH)),
  );
}

async function buildPlan(options: {
  repo: string;
  repoId: number;
  scope: Scope;
  apps: { promotionAppId: number; publisherAppId: number; actionsAppId: number };
  token: string;
  baseUrl: string;
  fetchImpl: FetchLike;
}): Promise<InternalPlan> {
  const repoResponse = await githubRequest({
    fetchImpl: options.fetchImpl,
    token: options.token,
    baseUrl: options.baseUrl,
    path: `/repos/${options.repo}`,
  });
  const repoData = requireApiRecord(repoResponse.data, "repositori");
  if (repoData["id"] !== options.repoId) {
    reject(
      1,
      `ID repositori tidak cocok: diharapkan ${String(options.repoId)}, diterima ${String(repoData["id"])}`,
    );
  }
  if (repoData["default_branch"] !== EXPECTED_DEFAULT_BRANCH) {
    reject(
      1,
      `Default branch repositori harus ${EXPECTED_DEFAULT_BRANCH}, bukan ${String(repoData["default_branch"])}`,
    );
  }

  const desired = validatedPublicRulesets(options.scope, options.apps);
  const desiredNormalized = desired.map((entry) =>
    normalizeRuleset(entry.payload, `desired ${entry.name}`),
  );
  const desiredRawByName = new Map(desired.map((entry) => [entry.name, entry.payload] as const));
  const legacyDefs =
    options.scope === "main"
      ? LEGACY_RULESETS
      : ([] as const satisfies readonly { id: number; name: string }[]);
  const legacyById = new Map<number, { id: number; name: string }>(
    legacyDefs.map((entry) => [entry.id, { id: entry.id, name: entry.name }] as const),
  );
  const relevantNames = new Set<string>([
    ...desiredNamesForScope(options.scope),
    ...legacyDefs.map((entry) => entry.name),
  ]);

  const summaries = await listRulesets(options);
  const detailIds = new Set<number>();
  for (const summary of summaries) {
    const id = requireApiPositiveInteger(summary["id"], "ruleset.id");
    const name = requireApiString(summary["name"], "ruleset.name");
    const legacy = legacyById.get(id);
    if (legacy && name !== legacy.name) {
      reject(
        1,
        `ID ruleset legacy ${String(id)} memiliki nama tidak terduga: ${name} (diharapkan ${legacy.name})`,
      );
    }
    if (relevantNames.has(name)) detailIds.add(id);
  }

  const details: Record<string, unknown>[] = [];
  for (const id of [...detailIds].sort((left, right) => left - right)) {
    const response = await githubRequest({
      fetchImpl: options.fetchImpl,
      token: options.token,
      baseUrl: options.baseUrl,
      path: `/repos/${options.repo}/rulesets/${String(id)}`,
    });
    const detail = requireApiRecord(response.data, `ruleset ${String(id)}`);
    const detailId = requireApiPositiveInteger(detail["id"], `ruleset ${String(id)}.id`);
    if (detailId !== id) {
      reject(1, `Readback ruleset ${String(id)} mengembalikan id tidak cocok: ${String(detailId)}`);
    }
    const legacyDetail = legacyById.get(detailId);
    if (legacyDetail && detail["name"] !== legacyDetail.name) {
      reject(
        1,
        `ID ruleset legacy ${String(detailId)} memiliki nama tidak terduga: ${String(detail["name"])}`,
      );
    }
    details.push(detail);
  }

  const operations: ReconcilePlanOperation[] = [];
  const liveState: Record<string, unknown> = {};
  const desiredIds = new Map<string, number>();
  for (const desiredEntry of desired) {
    const desiredNorm = normalizeRuleset(desiredEntry.payload, `desired ${desiredEntry.name}`);
    const matches = details.filter(
      (detail) => detail["name"] === desiredEntry.name && detail["source_type"] === "Repository",
    );
    if (matches.length > 1) {
      reject(1, `Ruleset repositori ganda untuk nama ${desiredEntry.name}`);
    }
    const live = matches[0];
    if (!live) {
      liveState[`desired:${desiredEntry.name}`] = null;
      operations.push({ action: "create", name: desiredEntry.name });
      continue;
    }
    const liveId = requireApiPositiveInteger(live["id"], `ruleset ${desiredEntry.name}.id`);
    const liveNorm = normalizeRuleset(live, `live ${desiredEntry.name}`);
    liveState[`desired:${desiredEntry.name}`] = liveNorm;
    desiredIds.set(desiredEntry.name, liveId);
    if (stableStringify(liveNorm) !== stableStringify(desiredNorm)) {
      operations.push({
        action: "update",
        name: desiredEntry.name,
        id: liveId,
        changes: changedFields(liveNorm, desiredNorm),
      });
    }
  }

  const legacyLiveById = new Map<number, Record<string, unknown>>();
  const legacyOperations: ReconcilePlanOperation[] = [];
  for (const legacy of legacyDefs) {
    const matches = details.filter((detail) => detail["name"] === legacy.name);
    if (matches.length > 1) reject(1, `Ruleset legacy ganda untuk nama ${legacy.name}`);
    const detail = matches[0];
    if (!detail) {
      liveState[`legacy:${legacy.name}`] = null;
      continue;
    }
    const detailId = requireApiPositiveInteger(detail["id"], `legacy ${legacy.name}.id`);
    if (detailId !== legacy.id) {
      reject(
        1,
        `ID ruleset legacy ${legacy.name} tidak cocok: diharapkan ${String(legacy.id)}, diterima ${String(detailId)}`,
      );
    }
    if (detail["source_type"] !== "Repository") {
      reject(1, `Ruleset legacy ${legacy.name} harus source_type Repository`);
    }
    if (detail["name"] !== legacy.name) {
      reject(1, `Nama ruleset legacy ${String(legacy.id)} tidak cocok`);
    }
    if (!rulesetTargetsBranch(detail, "main")) {
      reject(1, `Ruleset legacy ${legacy.name} harus menargetkan branch main`);
    }
    const liveNorm = normalizeRuleset(detail, `legacy ${legacy.name}`);
    liveState[`legacy:${legacy.name}`] = liveNorm;
    legacyLiveById.set(legacy.id, detail);
    if (liveNorm["enforcement"] !== "disabled") {
      legacyOperations.push({
        action: "disable",
        name: legacy.name,
        id: legacy.id,
        changes: ["enforcement"],
      });
    }
  }
  legacyOperations.sort(
    (left, right) => DISABLE_ORDER.indexOf(left.id ?? 0) - DISABLE_ORDER.indexOf(right.id ?? 0),
  );

  const allOperations = [...operations, ...legacyOperations];
  const digest = sha256Hex(
    stableStringify({
      scope: options.scope,
      repo: options.repo,
      repoId: options.repoId,
      desired: desiredNormalized,
      operations: allOperations,
      liveState,
    }),
  );
  const plan: ReconcilePlan = {
    scope: options.scope,
    repo: options.repo,
    repoId: options.repoId,
    digest,
    operations: allOperations,
    drift: allOperations.length > 0,
  };
  return {
    plan,
    desiredRawByName,
    desiredNormalized,
    desiredIds,
    legacyLiveById,
  };
}

function normalizeEffectiveRules(data: unknown): EffectiveRules {
  let rawRules: unknown[];
  if (isUnknownArray(data)) rawRules = data;
  else if (isRecord(data) && isUnknownArray(data["rules"])) rawRules = data["rules"];
  else reject(1, "Respons aturan efektif GitHub tidak valid");

  const rules: EffectiveRules["rules"] = [];
  const statusChecks: EffectiveStatusCheck[] = [];
  for (const entry of rawRules) {
    const rule = requireApiRecord(entry, "aturan efektif");
    const type = requireApiString(rule["type"], "aturan efektif.type");
    const parameters = isRecord(rule["parameters"]) ? rule["parameters"] : null;
    rules.push({ type, parameters });
    if (type !== "required_status_checks" || parameters === null) continue;
    const strictValue = parameters["strict_required_status_checks_policy"];
    const strict = typeof strictValue === "boolean" ? strictValue : null;
    const checks = parameters["required_status_checks"];
    if (!isUnknownArray(checks)) continue;
    for (const checkEntry of checks) {
      if (!isRecord(checkEntry)) continue;
      const context = checkEntry["context"];
      if (typeof context !== "string" || context.length === 0) continue;
      const integration = checkEntry["integration_id"];
      const integrationId =
        typeof integration === "number" && Number.isSafeInteger(integration) && integration > 0
          ? integration
          : null;
      statusChecks.push({ context, integrationId, strict });
    }
  }
  return { rules, statusChecks };
}

function hasRuleType(effective: EffectiveRules, type: string): boolean {
  return effective.rules.some((rule) => rule.type === type);
}

function assertIntegrityRules(effective: EffectiveRules, scopeLabel: string): void {
  for (const requiredType of ["required_linear_history", "deletion", "non_fast_forward"]) {
    if (!hasRuleType(effective, requiredType)) {
      reject(1, `Aturan efektif ${scopeLabel} tidak memuat ${requiredType}`);
    }
  }
}

function assertStagingEffective(effective: EffectiveRules, apps: { actionsAppId: number }): void {
  assertIntegrityRules(effective, "staging");
  if (effective.statusChecks.length === 0) {
    reject(1, "Aturan efektif staging tidak memuat required_status_checks pr-validation");
  }
  for (const check of effective.statusChecks) {
    if (check.context !== "pr-validation") {
      reject(1, `Aturan efektif staging memuat required_status_checks terlarang: ${check.context}`);
    }
    if (check.integrationId !== apps.actionsAppId) {
      reject(
        1,
        `Aturan efektif staging pr-validation wajib integration_id ${String(apps.actionsAppId)}`,
      );
    }
    if (check.strict !== true) {
      reject(1, "Aturan efektif staging pr-validation wajib strict true");
    }
  }
  const pullRequest = effective.rules.find((rule) => rule.type === "pull_request");
  if (!pullRequest || pullRequest.parameters?.["require_code_owner_review"] !== false) {
    reject(1, "Aturan efektif staging wajib require_code_owner_review false");
  }
}

function assertMainEffective(
  effective: EffectiveRules,
  options: { publisherAppId: number; final: boolean },
): void {
  assertIntegrityRules(effective, "main");
  const nightly = effective.statusChecks.find(
    (check) =>
      check.context === "nightly-validation" && check.integrationId === options.publisherAppId,
  );
  if (!nightly) {
    reject(
      1,
      `Aturan efektif main tidak memuat required_status_checks nightly-validation integration_id ${String(options.publisherAppId)}`,
    );
  }
  if (options.final) {
    if (nightly.strict !== false) {
      reject(1, "Aturan efektif main nightly-validation wajib strict false");
    }
    if (hasRuleType(effective, "pull_request")) {
      reject(1, "Aturan efektif main masih memuat rule pull_request legacy");
    }
    for (const forbidden of ["pr-validation", "trusted-quality-policy"]) {
      if (effective.statusChecks.some((check) => check.context === forbidden)) {
        reject(1, `Aturan efektif main masih memuat status check legacy ${forbidden}`);
      }
    }
  }
}

function buildDisablePayload(live: Record<string, unknown>, name: string): Record<string, unknown> {
  const sourceType = live["source_type"];
  if (sourceType !== "Repository") reject(1, `Ruleset legacy ${name} bukan repo-level`);
  const target = requireApiString(live["target"], `legacy ${name}.target`);
  const conditions = live["conditions"];
  const bypassActors = live["bypass_actors"] === undefined ? [] : live["bypass_actors"];
  const rules = live["rules"];
  if (!isRecord(conditions) || !isUnknownArray(bypassActors) || !isUnknownArray(rules)) {
    reject(1, `Payload live ruleset legacy ${name} tidak lengkap`);
  }
  return {
    name: requireApiString(live["name"], `legacy ${name}.name`),
    target,
    enforcement: "disabled",
    conditions,
    bypass_actors: bypassActors,
    rules,
  };
}

async function applyPlan(options: {
  repo: string;
  scope: Scope;
  apps: { promotionAppId: number; publisherAppId: number; actionsAppId: number };
  token: string;
  baseUrl: string;
  fetchImpl: FetchLike;
  internal: InternalPlan;
}): Promise<void> {
  const { internal } = options;
  if (internal.plan.operations.length === 0) return;
  const desiredIds = new Map(internal.desiredIds);

  for (const operation of internal.plan.operations) {
    if (operation.action === "disable") continue;
    const rawDesired = internal.desiredRawByName.get(operation.name);
    if (rawDesired === undefined) {
      reject(1, `Payload desired tidak ditemukan untuk ${operation.name}`);
    }
    if (operation.action === "create") {
      const response = await githubRequest({
        fetchImpl: options.fetchImpl,
        token: options.token,
        baseUrl: options.baseUrl,
        method: "POST",
        path: `/repos/${options.repo}/rulesets`,
        body: rawDesired,
      });
      const created = requireApiRecord(response.data, `ruleset dibuat ${operation.name}`);
      const id = requireApiPositiveInteger(created["id"], `ruleset dibuat ${operation.name}.id`);
      desiredIds.set(operation.name, id);
    } else {
      if (operation.id === undefined) {
        reject(1, `ID ruleset update tidak tersedia untuk ${operation.name}`);
      }
      await githubRequest({
        fetchImpl: options.fetchImpl,
        token: options.token,
        baseUrl: options.baseUrl,
        method: "PUT",
        path: `/repos/${options.repo}/rulesets/${String(operation.id)}`,
        body: rawDesired,
      });
      desiredIds.set(operation.name, operation.id);
    }
  }

  for (const desired of internal.desiredNormalized) {
    const name = desired.name;
    const id = desiredIds.get(name);
    if (id === undefined) reject(1, `ID ruleset desired ${name} tidak tersedia untuk readback`);
    const response = await githubRequest({
      fetchImpl: options.fetchImpl,
      token: options.token,
      baseUrl: options.baseUrl,
      path: `/repos/${options.repo}/rulesets/${String(id)}`,
    });
    const detail = requireApiRecord(response.data, `readback ruleset ${name}`);
    if (
      requireApiPositiveInteger(detail["id"], `readback ${name}.id`) !== id ||
      detail["source_type"] !== "Repository" ||
      detail["name"] !== name
    ) {
      reject(1, `Readback ruleset ${name} tidak cocok dengan identitas yang diharapkan`);
    }
    const readbackNorm = normalizeRuleset(detail, `readback ${name}`);
    if (stableStringify(readbackNorm) !== stableStringify(desired)) {
      reject(1, `Readback ruleset ${name} tidak cocok dengan desired`);
    }
  }

  const branch = options.scope === "staging" ? "staging" : "main";
  const effectiveBeforeDisable = normalizeEffectiveRules(
    (
      await githubRequest({
        fetchImpl: options.fetchImpl,
        token: options.token,
        baseUrl: options.baseUrl,
        path: `/repos/${options.repo}/rules/branches/${branch}`,
      })
    ).data,
  );
  if (options.scope === "staging") {
    assertStagingEffective(effectiveBeforeDisable, options.apps);
  } else {
    assertMainEffective(effectiveBeforeDisable, {
      publisherAppId: options.apps.publisherAppId,
      final: false,
    });
  }

  const disableOperations = internal.plan.operations
    .filter((operation) => operation.action === "disable")
    .sort(
      (left, right) => DISABLE_ORDER.indexOf(left.id ?? 0) - DISABLE_ORDER.indexOf(right.id ?? 0),
    );
  for (const operation of disableOperations) {
    if (operation.id === undefined)
      reject(1, `ID ruleset legacy tidak tersedia: ${operation.name}`);
    const live = internal.legacyLiveById.get(operation.id);
    if (!live) reject(1, `Payload live legacy tidak tersedia: ${operation.name}`);
    const body = buildDisablePayload(live, operation.name);
    await githubRequest({
      fetchImpl: options.fetchImpl,
      token: options.token,
      baseUrl: options.baseUrl,
      method: "PUT",
      path: `/repos/${options.repo}/rulesets/${String(operation.id)}`,
      body,
    });
    const readbackResponse = await githubRequest({
      fetchImpl: options.fetchImpl,
      token: options.token,
      baseUrl: options.baseUrl,
      path: `/repos/${options.repo}/rulesets/${String(operation.id)}`,
    });
    const readback = requireApiRecord(readbackResponse.data, `readback legacy ${operation.name}`);
    if (
      requireApiPositiveInteger(readback["id"], `readback legacy ${operation.name}.id`) !==
        operation.id ||
      readback["name"] !== operation.name ||
      readback["source_type"] !== "Repository" ||
      readback["enforcement"] !== "disabled"
    ) {
      reject(1, `Readback legacy ${operation.name} tidak berstatus disabled`);
    }
    const expected = normalizeRuleset(
      { ...live, enforcement: "disabled" },
      `legacy ${operation.name} disabled`,
    );
    const readbackNorm = normalizeRuleset(readback, `readback legacy ${operation.name}`);
    if (stableStringify(readbackNorm) !== stableStringify(expected)) {
      reject(1, `Readback legacy ${operation.name} tidak mempertahankan rules/actor`);
    }
  }

  const finalEffective = normalizeEffectiveRules(
    (
      await githubRequest({
        fetchImpl: options.fetchImpl,
        token: options.token,
        baseUrl: options.baseUrl,
        path: `/repos/${options.repo}/rules/branches/${branch}`,
      })
    ).data,
  );
  if (options.scope === "staging") {
    assertStagingEffective(finalEffective, options.apps);
  } else {
    assertMainEffective(finalEffective, {
      publisherAppId: options.apps.publisherAppId,
      final: true,
    });
  }
}

export async function reconcilePublicRulesets(
  options: ReconcilePublicRulesetsOptions,
): Promise<ReconcilePublicRulesetsResult> {
  const mode = parseArgument(() => requireChoice(options.mode, MODES, "mode"));
  const repo = parseArgument(() => requireRepository(options.repo, "repo"));
  const repoId = positiveInteger(options.repoId, "repo_id");
  const scope = parseArgument(() => requireChoice(options.scope, SCOPES, "scope"));
  const apps = validatedApps(options);
  void validatedPublicRulesets(scope, apps);
  const baseUrl = validateBaseUrl(options.baseUrl);
  const fetchImpl = requireFetch(options.fetchImpl);
  if (mode === "apply") {
    if (typeof options.confirm !== "string" || options.confirm.trim().length === 0) {
      reject(2, "--confirm <digest> wajib untuk apply");
    }
  }
  const token = requireToken(options.token ?? process.env["GH_TOKEN"]);
  const internal = await buildPlan({ repo, repoId, scope, apps, token, baseUrl, fetchImpl });
  const plan = internal.plan;
  if (mode === "plan") {
    return { exitCode: 0, output: { ...plan } };
  }
  if (mode === "verify") {
    return {
      exitCode: plan.drift || plan.operations.length > 0 ? 1 : 0,
      output: { ...plan },
    };
  }
  if (options.confirm !== plan.digest) {
    reject(2, "Digest konfirmasi tidak cocok dengan keadaan live saat ini");
  }
  await applyPlan({
    repo,
    scope,
    apps,
    token,
    baseUrl,
    fetchImpl,
    internal,
  });
  return {
    exitCode: 0,
    output: {
      scope: plan.scope,
      repo: plan.repo,
      repoId: plan.repoId,
      digest: plan.digest,
      applied: true,
      operations: plan.operations,
    },
  };
}

function parseCli(argv: readonly string[]): {
  mode: Mode;
  repo: string;
  repoId: number;
  scope: Scope;
  promotionAppId: number;
  publisherAppId: number;
  actionsAppId: number;
  confirm?: string | undefined;
} {
  const modeRaw = argv[0];
  if (typeof modeRaw !== "string") {
    reject(2, "Mode wajib: plan, apply, atau verify");
  }
  const mode = parseArgument(() => requireChoice(modeRaw, MODES, "mode"));
  const parsed = parseArgument(() => parseArgs(argv.slice(1)));
  const allowed = new Set([
    "repo",
    "repo-id",
    "scope",
    "promotion-app-id",
    "publisher-app-id",
    "actions-app-id",
    "confirm",
  ]);
  for (const key of parsed.keys()) {
    if (!allowed.has(key)) reject(2, `Argumen tidak dikenal: --${key}`);
  }
  const repo = parseArgument(() => requireRepository(requireArg(parsed, "repo"), "repo"));
  const repoId = positiveInteger(
    parseArgument(() => requireArg(parsed, "repo-id")),
    "repo_id",
  );
  const scope = parseArgument(() => requireChoice(requireArg(parsed, "scope"), SCOPES, "scope"));
  const promotionAppId = positiveInteger(
    parseArgument(() => requireArg(parsed, "promotion-app-id")),
    "promotion_app_id",
  );
  const publisherAppId = positiveInteger(
    parseArgument(() => requireArg(parsed, "publisher-app-id")),
    "publisher_app_id",
  );
  const actionsAppId = positiveInteger(
    parseArgument(() => requireArg(parsed, "actions-app-id")),
    "actions_app_id",
  );
  let confirm: string | undefined;
  if (parsed.has("confirm")) {
    confirm = parseArgument(() => requireArg(parsed, "confirm"));
  }
  if (mode === "apply" && (confirm === undefined || confirm.length === 0)) {
    reject(2, "--confirm <digest> wajib untuk apply");
  }
  return {
    mode,
    repo,
    repoId,
    scope,
    promotionAppId,
    publisherAppId,
    actionsAppId,
    ...(confirm !== undefined ? { confirm } : {}),
  };
}

export async function runReconcileCli(
  argv: readonly string[],
  options: {
    env?: NodeJS.ProcessEnv | undefined;
    fetchImpl?: FetchLike | null | undefined;
    baseUrl?: unknown;
    stdout?: ((text: string) => void) | undefined;
    stderr?: ((text: string) => void) | undefined;
  } = {},
): Promise<number> {
  const env = options.env ?? process.env;
  const stdout = options.stdout ?? ((text: string) => process.stdout.write(text));
  const stderr = options.stderr ?? ((text: string) => process.stderr.write(text));
  const rawToken = env["GH_TOKEN"];
  try {
    const parsed = parseCli(argv);
    const result = await reconcilePublicRulesets({
      ...parsed,
      token: rawToken,
      ...(options.baseUrl !== undefined ? { baseUrl: options.baseUrl } : {}),
      ...(options.fetchImpl !== undefined ? { fetchImpl: options.fetchImpl } : {}),
    });
    stdout(`${JSON.stringify(result.output, null, 2)}\n`);
    return result.exitCode;
  } catch (error) {
    const exitCode = error instanceof ReconcileError ? error.exitCode : 1;
    let message = errorMessage(error);
    const redactedToken = typeof rawToken === "string" ? rawToken.trim() : "";
    if (redactedToken.length > 0) {
      message = message.split(redactedToken).join("[REDACTED]");
    }
    stderr(`[reconcile-public-rulesets] ${message}\n`);
    return exitCode;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  void runReconcileCli(process.argv.slice(2)).then((exitCode) => {
    process.exitCode = exitCode;
  });
}
