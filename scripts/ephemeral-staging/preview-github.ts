import { createHmac, timingSafeEqual } from "node:crypto";
import {
  normalizeRepositoryPermission,
  permissionAllows,
  previewPlatformOrigin,
  previewPpidOrigin,
} from "./preview-contract.ts";
import type {
  PreviewContract,
  RepositoryPermission,
  RequiredCheckSpec,
  WorkflowRunCheckSpec,
} from "./preview-contract.ts";
import { PreviewError } from "./preview-queue.ts";
import type {
  OutboxEntry,
  PreviewQueueStore,
  PreviewSession,
  PreviewSubscription,
} from "./preview-queue.ts";
import { isRecord, isUnknownArray, sha256Text } from "./util.ts";
import type {
  PreviewPollerGitHubApi,
  PreviewPollActor,
  PreviewPollComment,
  PreviewPollIssueEvent,
} from "./preview-poller.ts";

const MAX_WEBHOOK_BYTES = 1024 * 1024;
const PAGE_SIZE = 100;
const BOT_LOGIN_SUFFIX = "[bot]";

export type PreviewCommand = "preview" | "takeover" | "extend" | "rebuild" | "stop" | "approve";

export interface GitHubPullRequest {
  number: number;
  state: "open" | "closed";
  merged: boolean;
  baseRef: string;
  baseSha: string;
  headSha: string;
  headRepositoryId: number;
  headRepository: string;
  htmlUrl: string | null;
}

export interface RepositoryAccess {
  userId: number | null;
  role: RepositoryPermission;
}

export interface PreviewGitHubApi {
  getRepositoryPermission(repository: string, login: string): Promise<RepositoryAccess>;
  getPullRequest(repository: string, prNumber: number): Promise<GitHubPullRequest>;
  createComment(repository: string, prNumber: number, body: string): Promise<{ id: number }>;
  updateComment(repository: string, commentId: number, body: string): Promise<void>;
  addLabel(repository: string, prNumber: number, label: string): Promise<void>;
  removeLabel(repository: string, prNumber: number, label: string): Promise<void>;
  createDeployment(input: {
    repository: string;
    ref: string;
    environment: string;
    description: string;
  }): Promise<{ id: number }>;
  createDeploymentStatus(input: {
    repository: string;
    deploymentId: number;
    state: "success" | "inactive" | "in_progress" | "failure";
    description: string;
    environmentUrl?: string | undefined;
  }): Promise<void>;
}

export interface PreviewValidationOutcome {
  check: RequiredCheckSpec;
  passed: boolean;
  repositoryId: number;
  repository: string;
  prNumber: number;
  headSha: string;
  baseSha: string;
  failureReason: string | undefined;
  runUrl: string | undefined;
}

export interface ParsedPreviewCommand {
  command: PreviewCommand;
  targetSha: string | null;
}

export function parsePreviewCommandDetailed(body: string): ParsedPreviewCommand | null {
  if (typeof body !== "string") return null;
  const trimmed = body.trim();
  if (trimmed.length === 0 || trimmed.includes("\n") || trimmed.includes("\r")) return null;
  const normalized = trimmed.replace(/\s+/g, " ");
  if (normalized === "/preview") return { command: "preview", targetSha: null };
  const match = /^\/preview (takeover|extend|rebuild|stop|approve)(?: ([0-9a-f]{40}))?$/.exec(
    normalized,
  );
  if (!match || match[1] === undefined) return null;
  const action = match[1];
  const targetSha = match[2] ?? null;
  if (targetSha !== null && action !== "takeover" && action !== "approve") return null;
  if (action === "takeover") return { command: "takeover", targetSha };
  if (action === "extend") return { command: "extend", targetSha: null };
  if (action === "rebuild") return { command: "rebuild", targetSha: null };
  if (action === "stop") return { command: "stop", targetSha: null };
  return { command: "approve", targetSha };
}

export function parsePreviewCommand(body: string): PreviewCommand | null {
  return parsePreviewCommandDetailed(body)?.command ?? null;
}

export function commandPermissionRequirement(command: PreviewCommand): "manage" | "maintain" {
  return command === "takeover" || command === "approve" ? "maintain" : "manage";
}

export function authorizePreviewCommand(
  contract: PreviewContract,
  command: PreviewCommand,
  access: RepositoryAccess,
  actorId: number,
): boolean {
  if (!Number.isSafeInteger(actorId) || actorId <= 0) return false;
  if (!contract.ownerActorIds.includes(actorId)) return false;
  if (access.userId !== actorId) return false;
  const requirement = commandPermissionRequirement(command);
  return requirement === "maintain"
    ? permissionAllows(contract.permissions.maintain, access.role)
    : permissionAllows(contract.permissions.manage, access.role);
}

export function verifyWebhookSignature(
  secret: string,
  rawBody: Buffer | string,
  signatureHeader: string | undefined,
): boolean {
  if (!secret || typeof signatureHeader !== "string") return false;
  const match = /^sha256=([0-9a-f]{64})$/.exec(signatureHeader.trim());
  if (!match || match[1] === undefined) return false;
  const body = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody, "utf8");
  const expected = createHmac("sha256", secret).update(body).digest("hex");
  const provided = match[1];
  const expectedBuffer = Buffer.from(expected, "utf8");
  const providedBuffer = Buffer.from(provided, "utf8");
  return (
    expectedBuffer.length === providedBuffer.length &&
    timingSafeEqual(expectedBuffer, providedBuffer)
  );
}

export function isBotSender(sender: unknown): boolean {
  if (!isRecord(sender)) return false;
  return (
    sender["type"] === "Bot" ||
    (typeof sender["login"] === "string" && sender["login"].endsWith(BOT_LOGIN_SUFFIX))
  );
}

function shortSha(sha: string): string {
  return sha.slice(0, 7);
}

function formatWibTime(isoValue: string): string {
  const timestamp = Date.parse(isoValue);
  if (!Number.isFinite(timestamp)) return "-";
  const shifted = new Date(timestamp + 7 * 60 * 60 * 1000);
  const hours = String(shifted.getUTCHours()).padStart(2, "0");
  const minutes = String(shifted.getUTCMinutes()).padStart(2, "0");
  return `${hours}.${minutes}`;
}

function sanitizeCommentText(value: string, maxLength = 180): string {
  return value
    .replace(/[\r\n]+/g, " ")
    .replace(/[`<>]/g, "")
    .trim()
    .slice(0, maxLength);
}

function activeSessionForPr(
  queue: PreviewQueueStore,
  subscription: PreviewSubscription,
): PreviewSession | null {
  if (!subscription.active || subscription.activeSessionId === null) return null;
  const session = queue.getSession(subscription.activeSessionId);
  if (!session) return null;
  if (session.kind !== "preview" || session.prNumber !== subscription.prNumber) return null;
  return session;
}

function queuePosition(queue: PreviewQueueStore, subscription: PreviewSubscription): number {
  const ready = queue
    .listSubscriptions()
    .filter(
      (entry) =>
        entry.active &&
        entry.activeSessionId === null &&
        entry.candidateState === "ci_passed" &&
        !entry.restoreEligible,
    )
    .sort((left, right) => {
      const leftReady = left.candidateReadyAt ?? "";
      const rightReady = right.candidateReadyAt ?? "";
      if (leftReady !== rightReady) return leftReady.localeCompare(rightReady);
      if (left.requestedAt !== right.requestedAt) {
        return left.requestedAt.localeCompare(right.requestedAt);
      }
      return left.prNumber - right.prNumber;
    });
  const index = ready.findIndex(
    (entry) =>
      entry.repositoryId === subscription.repositoryId && entry.prNumber === subscription.prNumber,
  );
  return index < 0 ? ready.length + 1 : index + 1;
}

function activeJobLabel(queue: PreviewQueueStore): string {
  const active = queue.getActiveSession();
  if (!active) return "slot kosong";
  if (active.kind === "nightly") return "nightly";
  return active.prNumber === null ? "preview lain" : `preview PR #${String(active.prNumber)}`;
}

function pendingLine(queue: PreviewQueueStore, subscription: PreviewSubscription): string | null {
  if (!subscription.active) return null;
  const forkApproved =
    !subscription.isFork ||
    queue.hasForkApproval(subscription.repositoryId, subscription.prNumber, subscription.headSha);
  if (subscription.candidateState === "waiting_ci") {
    return `⏳ Commit \`${shortSha(subscription.headSha)}\` menunggu validasi CI.`;
  }
  if (subscription.candidateState === "ci_failed") {
    const reason = sanitizeCommentText(subscription.failureReason ?? "Validasi CI gagal");
    const suffix = subscription.runUrl !== null ? ` · [Lihat run](${subscription.runUrl})` : "";
    return `🔴 Validasi commit \`${shortSha(subscription.headSha)}\` gagal: ${reason}${suffix}`;
  }
  if (!forkApproved) {
    return `🔒 Fork memerlukan persetujuan maintainer untuk commit \`${shortSha(subscription.headSha)}\` melalui \`/preview approve\`.`;
  }
  const active = queue.getActiveSession();
  if (active && active.kind === "preview" && active.prNumber === subscription.prNumber) return null;
  const position = queuePosition(queue, subscription);
  return `⏳ Commit \`${shortSha(subscription.headSha)}\` dalam antrean posisi ${String(position)} · menunggu ${activeJobLabel(queue)}.`;
}

export function renderPreviewComment(
  queue: PreviewQueueStore,
  contract: PreviewContract,
  repositoryId: number,
  prNumber: number,
): string | null {
  const subscription = queue.getSubscription(repositoryId, prNumber);
  const latestSession = queue.getLatestSessionForPr(repositoryId, prNumber);
  if (!subscription) {
    if (!latestSession) return null;
    return [
      `⚪ Preview PR #${String(prNumber)} tidak aktif.`,
      `Gunakan \`${contract.command}\` atau tambahkan label \`${contract.label}\` untuk meminta preview baru.`,
    ].join("\n");
  }
  const session = activeSessionForPr(queue, subscription);
  const lines: string[] = [];
  const sessionReady =
    subscription.active &&
    session !== null &&
    session.status === "ready" &&
    session.platformHostname !== null &&
    session.ppidHostname !== null;
  if (sessionReady && session.platformHostname !== null && session.ppidHostname !== null) {
    const expiry = formatWibTime(session.expiresAt ?? subscription.expiresAt ?? "");
    const platformUrl = previewPlatformOrigin(contract, prNumber);
    const ppidUrl = previewPpidOrigin(contract, prNumber);
    void session;
    lines.push(
      `🟢 Preview PR #${String(prNumber)} aktif · commit \`${shortSha(session.candidateSha)}\` · berakhir pukul ${expiry} WIB`,
    );
    lines.push(`[Buka Platform](${platformUrl}) · [Buka PPID](${ppidUrl})`);
    lines.push(
      `Gunakan \`${contract.command} extend\`, \`${contract.command} rebuild\`, atau \`${contract.command} stop\`. Data sementara akan dihapus saat sesi berhenti.`,
    );
    if (subscription.headSha !== session.candidateSha) {
      const pendingOther = pendingLine(queue, subscription);
      if (pendingOther !== null) lines.push(pendingOther);
    }
  } else if (subscription.active) {
    const pending = pendingLine(queue, subscription);
    if (pending !== null) {
      lines.push(pending);
    } else if (session !== null && session.status !== "ready") {
      lines.push(
        `🟡 Preview PR #${String(prNumber)} · commit \`${shortSha(session.candidateSha)}\` sedang disiapkan.`,
      );
    } else if (latestSession !== null && latestSession.status === "stopping") {
      lines.push(`🟡 Preview PR #${String(prNumber)} sedang dihentikan.`);
    } else {
      lines.push(`⏳ Preview PR #${String(prNumber)} dalam antrean.`);
    }
  } else {
    lines.push(`⚪ Preview PR #${String(prNumber)} tidak aktif.`);
    if (session !== null && session.stopReason === "takeover") {
      lines.push("Sesi diambil alih oleh preview lain.");
    } else if (session !== null && session.failureReason !== null) {
      lines.push(`Alasan: ${sanitizeCommentText(session.failureReason)}`);
    }
    lines.push(
      `Gunakan \`${contract.command}\` atau tambahkan label \`${contract.label}\` untuk meminta preview baru. Data sementara sudah dibersihkan.`,
    );
  }
  return lines.join("\n");
}

function extractPublisher(record: Record<string, unknown>): { id: number; login: string } | null {
  const candidates: unknown[] = [record["publisher"], record["app"]];
  for (const candidate of candidates) {
    if (!isRecord(candidate)) continue;
    const id = candidate["id"];
    const loginRaw = candidate["login"] ?? candidate["slug"];
    if (
      typeof id === "number" &&
      Number.isSafeInteger(id) &&
      id > 0 &&
      typeof loginRaw === "string"
    ) {
      const login = loginRaw.endsWith(BOT_LOGIN_SUFFIX)
        ? loginRaw
        : `${loginRaw}${BOT_LOGIN_SUFFIX}`;
      return { id, login };
    }
  }
  return null;
}

export interface WorkflowRunValidationCandidate {
  check: WorkflowRunCheckSpec;
  repositoryId: number;
  repository: string;
  prNumber: number;
  headSha: string;
  baseSha: string;
  runUrl: string | undefined;
  completed: boolean;
  conclusion: string | null;
  runNumber: number;
  runAttempt: number;
  runId: number;
}

function optionalNonNegativeInteger(value: unknown): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

export function inspectWorkflowRunValidation(
  contract: PreviewContract,
  payload: Record<string, unknown>,
): { ok: true; candidate: WorkflowRunValidationCandidate } | { ok: false; reason: string } {
  const action = payload["action"];
  const repository = payload["repository"];
  const workflowRun = payload["workflow_run"];
  if (!isRecord(repository) || !isRecord(workflowRun)) {
    return { ok: false, reason: "Payload workflow_run tidak lengkap" };
  }
  const displayTitle = workflowRun["display_title"];
  const repositoryId = repository["id"];
  const repositoryName = repository["full_name"];
  if (
    typeof repositoryId !== "number" ||
    !Number.isSafeInteger(repositoryId) ||
    repositoryId <= 0 ||
    typeof repositoryName !== "string" ||
    !contract.allowedRepositories.includes(repositoryName)
  ) {
    return { ok: false, reason: "Repository tidak diizinkan" };
  }
  if (repositoryName === contract.repository && repositoryId !== contract.repositoryId) {
    return { ok: false, reason: "ID repository tidak cocok" };
  }
  const name = workflowRun["name"];
  const path = workflowRun["path"];
  const event = workflowRun["event"];
  const conclusionRaw = workflowRun["conclusion"];
  const headSha = workflowRun["head_sha"];
  if (
    typeof name !== "string" ||
    typeof path !== "string" ||
    typeof event !== "string" ||
    typeof headSha !== "string" ||
    !/^[0-9a-f]{40}$/.test(headSha)
  ) {
    return { ok: false, reason: "Identitas workflow tidak lengkap" };
  }
  const check = contract.requiredChecks.find(
    (entry) =>
      entry.kind === "workflow_run" && entry.workflowPath === path && entry.event === event,
  );
  if (!check || check.kind !== "workflow_run") {
    return { ok: false, reason: "Workflow tidak termasuk pemeriksaan yang diharapkan" };
  }
  const publisher = extractPublisher(workflowRun) ?? extractPublisher(payload);
  if (
    !publisher ||
    publisher.id !== check.publisherId ||
    publisher.login !== check.publisherLogin
  ) {
    return { ok: false, reason: "Penerbit workflow tidak dapat diverifikasi" };
  }
  const runRepository = workflowRun["repository"];
  if (!isRecord(runRepository) || runRepository["id"] !== repositoryId) {
    return { ok: false, reason: "Repository run tidak cocok" };
  }
  const headRepository = workflowRun["head_repository"];
  if (isRecord(headRepository)) {
    const headRepoName = headRepository["full_name"];
    if (typeof headRepoName !== "string" || !contract.allowedRepositories.includes(headRepoName)) {
      return { ok: false, reason: "Head repository workflow tidak diizinkan" };
    }
  }
  const pullRequests = workflowRun["pull_requests"];
  if (!isUnknownArray(pullRequests)) {
    return { ok: false, reason: "Pull request workflow tidak tersedia" };
  }
  let pr: Record<string, unknown> | null = null;
  for (const entry of pullRequests) {
    if (!isRecord(entry)) continue;
    const base = entry["base"];
    const head = entry["head"];
    if (!isRecord(base) || !isRecord(head)) continue;
    if (base["ref"] === contract.targetBranch && head["sha"] === headSha) {
      pr = entry;
      break;
    }
  }
  if (pr === null) {
    return { ok: false, reason: "Kandidat workflow tidak cocok dengan PR staging" };
  }
  const prNumber = pr["number"];
  const base = pr["base"];
  const baseSha = isRecord(base) ? base["sha"] : null;
  if (
    typeof prNumber !== "number" ||
    !Number.isSafeInteger(prNumber) ||
    prNumber <= 0 ||
    typeof baseSha !== "string" ||
    !/^[0-9a-f]{40}$/.test(baseSha)
  ) {
    return { ok: false, reason: "Nomor atau SHA PR tidak valid" };
  }
  const expectedTitle = `${check.runTitlePrefix} #${String(prNumber)}`;
  if (typeof displayTitle !== "string" || displayTitle !== expectedTitle) {
    return { ok: false, reason: "Judul workflow bukan validasi kandidat" };
  }
  const status = workflowRun["status"];
  const completed = action === "completed" && (status === undefined || status === "completed");
  const conclusion = typeof conclusionRaw === "string" ? conclusionRaw : null;
  const runUrlRaw = workflowRun["html_url"];
  const runUrl =
    typeof runUrlRaw === "string" && /^https:\/\/github\.com\//.test(runUrlRaw)
      ? runUrlRaw
      : undefined;
  return {
    ok: true,
    candidate: {
      check,
      repositoryId,
      repository: repositoryName,
      prNumber,
      headSha,
      baseSha,
      runUrl,
      completed,
      conclusion,
      runNumber: optionalNonNegativeInteger(workflowRun["run_number"]),
      runAttempt: Math.max(1, optionalNonNegativeInteger(workflowRun["run_attempt"])),
      runId: optionalNonNegativeInteger(workflowRun["id"]),
    },
  };
}

export function verifyWorkflowRunValidation(
  contract: PreviewContract,
  payload: Record<string, unknown>,
): { ok: true; outcome: PreviewValidationOutcome } | { ok: false; reason: string } {
  const inspected = inspectWorkflowRunValidation(contract, payload);
  if (!inspected.ok) return inspected;
  const candidate = inspected.candidate;
  if (!candidate.completed) return { ok: false, reason: "Workflow belum selesai" };
  const passed = candidate.conclusion === "success";
  const failureReason = passed
    ? undefined
    : `Workflow ${candidate.check.name} selesai dengan status ${candidate.conclusion ?? "tidak diketahui"}`;
  return {
    ok: true,
    outcome: {
      check: candidate.check,
      passed,
      repositoryId: candidate.repositoryId,
      repository: candidate.repository,
      prNumber: candidate.prNumber,
      headSha: candidate.headSha,
      baseSha: candidate.baseSha,
      failureReason,
      runUrl: candidate.runUrl,
    },
  };
}
export interface GitHubCommitStatus {
  context: string;
  state: string;
  sha: string;
  creatorId: number | null;
  creatorLogin: string | null;
  targetUrl: string | null;
  description: string | null;
  updatedAt: string | null;
}

export function verifyCommitStatusValidation(
  contract: PreviewContract,
  status: GitHubCommitStatus,
  expected: {
    repositoryId: number;
    repository: string;
    prNumber: number;
    headSha: string;
    baseSha: string;
  },
): { ok: true; outcome: PreviewValidationOutcome } | { ok: false; reason: string } {
  const check = contract.requiredChecks.find(
    (entry) => entry.kind === "commit_status" && entry.context === status.context,
  );
  if (!check || check.kind !== "commit_status") {
    return { ok: false, reason: "Commit status tidak termasuk pemeriksaan yang diharapkan" };
  }
  if (status.sha !== expected.headSha)
    return { ok: false, reason: "SHA commit status tidak cocok" };
  if (status.creatorId !== check.creatorId || status.creatorLogin !== check.creatorLogin) {
    return { ok: false, reason: "Penerbit commit status tidak dapat diverifikasi" };
  }
  if (status.state === "pending") return { ok: false, reason: "Commit status masih pending" };
  if (!["success", "failure", "error"].includes(status.state)) {
    return { ok: false, reason: "Status commit status tidak dikenal" };
  }
  if (status.targetUrl === null)
    return { ok: false, reason: "target_url commit status wajib tersedia" };
  let target: URL;
  try {
    target = new URL(status.targetUrl);
  } catch {
    return { ok: false, reason: "target_url commit status tidak valid" };
  }
  if (
    target.protocol !== "https:" ||
    target.hostname !== "github.com" ||
    target.username ||
    target.password
  ) {
    return { ok: false, reason: "target_url commit status harus menunjuk GitHub" };
  }
  const expectedPrefix = `/${expected.repository}`;
  if (!target.pathname.startsWith(`${expectedPrefix}${check.targetRunPathPattern}`)) {
    return { ok: false, reason: "target_url commit status bukan run repositori yang diharapkan" };
  }
  const runIdText = target.pathname.slice(`${expectedPrefix}${check.targetRunPathPattern}`.length);
  if (!/^[1-9][0-9]*$/.test(runIdText)) {
    return { ok: false, reason: "ID run pada target_url tidak valid" };
  }
  const query = target.searchParams;
  if (
    query.get("pr") !== String(expected.prNumber) ||
    query.get("head") !== expected.headSha ||
    query.get("base") !== expected.baseSha ||
    !/^[1-9][0-9]*$/.test(query.get("attempt") ?? "")
  ) {
    return {
      ok: false,
      reason: "target_url tidak mengikat PR, head, base, dan attempt yang cocok",
    };
  }
  const passed = status.state === "success";
  const failureReason = passed
    ? undefined
    : `Commit status ${check.name} berstatus ${status.state}`;
  return {
    ok: true,
    outcome: {
      check,
      passed,
      repositoryId: expected.repositoryId,
      repository: expected.repository,
      prNumber: expected.prNumber,
      headSha: expected.headSha,
      baseSha: expected.baseSha,
      failureReason,
      runUrl: status.targetUrl,
    },
  };
}

function headerValue(
  headers: Record<string, string | undefined>,
  name: string,
): string | undefined {
  const direct = headers[name];
  if (direct !== undefined) return direct;
  const match = Object.keys(headers).find((key) => key.toLowerCase() === name.toLowerCase());
  return match === undefined ? undefined : headers[match];
}

function parsePullRequestRecord(
  repositoryId: number,
  repository: string,
  pullRequest: Record<string, unknown>,
): GitHubPullRequest {
  const number = pullRequest["number"];
  const state = pullRequest["state"];
  const merged = pullRequest["merged"] === true;
  const base = pullRequest["base"];
  const head = pullRequest["head"];
  if (
    typeof number !== "number" ||
    !Number.isSafeInteger(number) ||
    number <= 0 ||
    (state !== "open" && state !== "closed") ||
    !isRecord(base) ||
    !isRecord(head)
  ) {
    throw new PreviewError("invalid", "Metadata pull request tidak valid");
  }
  const baseRef = base["ref"];
  const baseSha = base["sha"];
  const headSha = head["sha"];
  const headRepo = head["repo"];
  if (
    typeof baseRef !== "string" ||
    typeof baseSha !== "string" ||
    !/^[0-9a-f]{40}$/.test(baseSha) ||
    typeof headSha !== "string" ||
    !/^[0-9a-f]{40}$/.test(headSha) ||
    !isRecord(headRepo)
  ) {
    throw new PreviewError("invalid", "Metadata commit pull request tidak valid");
  }
  const headRepoId = headRepo["id"];
  const headRepoName = headRepo["full_name"];
  if (
    typeof headRepoId !== "number" ||
    !Number.isSafeInteger(headRepoId) ||
    headRepoId <= 0 ||
    typeof headRepoName !== "string"
  ) {
    throw new PreviewError("invalid", "Repository head pull request tidak valid");
  }
  void repositoryId;
  void repository;
  const htmlUrl = pullRequest["html_url"];
  return {
    number,
    state,
    merged,
    baseRef,
    baseSha,
    headSha,
    headRepositoryId: headRepoId,
    headRepository: headRepoName,
    htmlUrl:
      typeof htmlUrl === "string" && htmlUrl.startsWith("https://github.com/") ? htmlUrl : null,
  };
}

export interface PreviewWebhookDeps {
  contract: PreviewContract;
  queue: PreviewQueueStore;
  api: PreviewGitHubApi;
  secret: string;
  now?: (() => Date) | undefined;
}

export interface PreviewWebhookRequest {
  headers: Record<string, string | undefined>;
  rawBody: Buffer | string;
}

export interface PreviewWebhookResponse {
  status: number;
  body: Record<string, unknown>;
}

function validateRepositoryPayload(
  contract: PreviewContract,
  repository: unknown,
): { id: number; name: string } | null {
  if (!isRecord(repository)) return null;
  const id = repository["id"];
  const name = repository["full_name"];
  if (
    typeof id !== "number" ||
    !Number.isSafeInteger(id) ||
    id <= 0 ||
    typeof name !== "string" ||
    !contract.allowedRepositories.includes(name)
  ) {
    return null;
  }
  if (name === contract.repository && id !== contract.repositoryId) return null;
  return { id, name };
}

function isForkPullRequest(repositoryId: number, pr: GitHubPullRequest): boolean {
  return pr.headRepositoryId !== repositoryId;
}

function actorFromSender(sender: unknown): { id: number; login: string } | null {
  if (!isRecord(sender)) return null;
  const id = sender["id"];
  const login = sender["login"];
  if (typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0 || typeof login !== "string") {
    return null;
  }
  return { id, login };
}

function subscribeFromPr(
  queue: PreviewQueueStore,
  repositoryId: number,
  repository: string,
  pr: GitHubPullRequest,
  actor: { id: number; login: string },
  source: "label" | "command",
  now: Date,
): void {
  queue.subscribePreview({
    repositoryId,
    repository,
    prNumber: pr.number,
    headSha: pr.headSha,
    baseSha: pr.baseSha,
    targetBranch: pr.baseRef,
    headRepositoryId: pr.headRepositoryId,
    headRepository: pr.headRepository,
    isFork: isForkPullRequest(repositoryId, pr),
    actorId: actor.id,
    actorLogin: actor.login,
    source,
    now,
  });
}

async function processIssueComment(
  deps: PreviewWebhookDeps,
  payload: Record<string, unknown>,
  repository: { id: number; name: string },
  deliveryId: string,
  action: string,
  now: Date,
): Promise<PreviewWebhookResponse> {
  if (action !== "created") return { status: 202, body: { accepted: true, ignored: "action" } };
  const issue = payload["issue"];
  const comment = payload["comment"];
  const sender = payload["sender"];
  if (!isRecord(issue) || !isRecord(comment) || !isRecord(issue["pull_request"])) {
    return { status: 202, body: { accepted: true, ignored: "not-pull-request" } };
  }
  if (isBotSender(sender)) return { status: 202, body: { accepted: true, ignored: "bot" } };
  const actor = actorFromSender(sender);
  if (!actor) return { status: 202, body: { accepted: true, ignored: "actor" } };
  const body = comment["body"];
  if (typeof body !== "string") return { status: 202, body: { accepted: true, ignored: "body" } };
  const parsedCommand = parsePreviewCommandDetailed(body);
  if (parsedCommand === null) return { status: 202, body: { accepted: true, ignored: "command" } };
  const command = parsedCommand.command;
  const prNumber = issue["number"];
  const commentId = comment["id"];
  if (
    typeof prNumber !== "number" ||
    !Number.isSafeInteger(prNumber) ||
    prNumber <= 0 ||
    typeof commentId !== "number" ||
    !Number.isSafeInteger(commentId) ||
    commentId <= 0
  ) {
    return { status: 202, body: { accepted: true, ignored: "identifiers" } };
  }
  const updatedAt = comment["updated_at"];
  const commandId = `${String(commentId)}:${typeof updatedAt === "string" ? updatedAt : ""}:${command}`;
  const recorded = deps.queue.recordCommand({
    commandId,
    deliveryId,
    repositoryId: repository.id,
    prNumber,
    commentId,
    actorId: actor.id,
    actorLogin: actor.login,
    command,
    headSha: "",
    receivedAt: now,
  });
  if (!recorded) {
    return { status: 202, body: { accepted: true, duplicate: true } };
  }
  try {
    const access = await deps.api.getRepositoryPermission(repository.name, actor.login);
    if (!authorizePreviewCommand(deps.contract, command, access, actor.id)) {
      deps.queue.markCommandProcessed(commandId, now);
      return { status: 202, body: { accepted: true, ignored: "permission" } };
    }
    const pr = await deps.api.getPullRequest(repository.name, prNumber);
    if (pr.state !== "open" || pr.merged || pr.baseRef !== deps.contract.targetBranch) {
      if (command === "stop") {
        deps.queue.stopPreview({
          repositoryId: repository.id,
          prNumber,
          reason: pr.merged ? "merged" : pr.state === "closed" ? "closed" : "target_changed",
          actorId: actor.id,
          actorLogin: actor.login,
          now,
        });
      }
      deps.queue.markCommandProcessed(commandId, now);
      return { status: 202, body: { accepted: true, ignored: "pr-state" } };
    }
    if (parsedCommand.targetSha !== null && parsedCommand.targetSha !== pr.headSha) {
      deps.queue.markCommandProcessed(commandId, now);
      return { status: 202, body: { accepted: true, ignored: "sha-mismatch" } };
    }
    if (command === "preview") {
      subscribeFromPr(deps.queue, repository.id, repository.name, pr, actor, "command", now);
      deps.queue.recordUserActivity({
        repositoryId: repository.id,
        prNumber,
        actorId: actor.id,
        now,
      });
    } else if (command === "takeover") {
      const existing = deps.queue.getSubscription(repository.id, prNumber);
      if (!existing || !existing.active || existing.headSha !== pr.headSha) {
        subscribeFromPr(deps.queue, repository.id, repository.name, pr, actor, "command", now);
      }
      deps.queue.recordUserActivity({
        repositoryId: repository.id,
        prNumber,
        actorId: actor.id,
        now,
      });
      try {
        deps.queue.requestTakeover({
          repositoryId: repository.id,
          prNumber,
          actorId: actor.id,
          actorLogin: actor.login,
          isMaintainer: true,
          now,
        });
      } catch (error) {
        if (!(error instanceof PreviewError)) throw error;
      }
    } else if (command === "extend") {
      deps.queue.recordUserActivity({
        repositoryId: repository.id,
        prNumber,
        actorId: actor.id,
        now,
      });
      try {
        deps.queue.extendPreview({
          repositoryId: repository.id,
          prNumber,
          actorId: actor.id,
          actorLogin: actor.login,
          extendMs: deps.contract.extendTtlMs,
          now,
        });
      } catch (error) {
        if (!(error instanceof PreviewError)) throw error;
      }
    } else if (command === "rebuild") {
      deps.queue.recordUserActivity({
        repositoryId: repository.id,
        prNumber,
        actorId: actor.id,
        now,
      });
      try {
        deps.queue.rebuildPreview({
          repositoryId: repository.id,
          prNumber,
          actorId: actor.id,
          actorLogin: actor.login,
          now,
        });
      } catch (error) {
        if (!(error instanceof PreviewError)) throw error;
      }
    } else if (command === "stop") {
      deps.queue.stopPreview({
        repositoryId: repository.id,
        prNumber,
        reason: "stop",
        actorId: actor.id,
        actorLogin: actor.login,
        now,
      });
    } else {
      deps.queue.recordUserActivity({
        repositoryId: repository.id,
        prNumber,
        actorId: actor.id,
        now,
      });
      try {
        deps.queue.approveFork({
          repositoryId: repository.id,
          prNumber,
          headSha: pr.headSha,
          approverId: actor.id,
          approverLogin: actor.login,
          isMaintainer: true,
          now,
        });
      } catch (error) {
        if (!(error instanceof PreviewError)) throw error;
      }
    }
    deps.queue.markCommandProcessed(commandId, now);
    return { status: 202, body: { accepted: true, command } };
  } catch (error) {
    return {
      status: 503,
      body: {
        accepted: true,
        deferred: true,
        error: error instanceof Error ? error.message.slice(0, 200) : "unknown",
      },
    };
  }
}

export async function handlePreviewWebhook(
  request: PreviewWebhookRequest,
  deps: PreviewWebhookDeps,
): Promise<PreviewWebhookResponse> {
  const now = (deps.now ?? (() => new Date()))();
  const rawBody = Buffer.isBuffer(request.rawBody)
    ? request.rawBody
    : Buffer.from(request.rawBody, "utf8");
  if (rawBody.length === 0 || rawBody.length > MAX_WEBHOOK_BYTES) {
    return { status: 413, body: { accepted: false, error: "size" } };
  }
  const event = headerValue(request.headers, "x-github-event");
  const deliveryId = headerValue(request.headers, "x-github-delivery");
  const signature = headerValue(request.headers, "x-hub-signature-256");
  if (!event || !deliveryId || !/^[A-Za-z0-9._-]{1,128}$/.test(deliveryId)) {
    return { status: 400, body: { accepted: false, error: "headers" } };
  }
  if (!verifyWebhookSignature(deps.secret, rawBody, signature)) {
    return { status: 401, body: { accepted: false, error: "signature" } };
  }
  let payload: unknown;
  try {
    payload = JSON.parse(rawBody.toString("utf8")) as unknown;
  } catch {
    return { status: 400, body: { accepted: false, error: "json" } };
  }
  if (!isRecord(payload)) return { status: 400, body: { accepted: false, error: "payload" } };
  const action = typeof payload["action"] === "string" ? payload["action"] : "";
  const digest = sha256Text(rawBody.toString("utf8"));
  const fresh = deps.queue.registerDelivery(deliveryId, event, action, digest, now);
  if (!fresh) return { status: 200, body: { accepted: true, duplicate: true } };
  const repository = validateRepositoryPayload(deps.contract, payload["repository"]);
  if (!repository) return { status: 202, body: { accepted: true, ignored: "repository" } };
  if (event === "issue_comment") {
    return processIssueComment(deps, payload, repository, deliveryId, action, now);
  }
  if (event === "workflow_run") {
    const verification = verifyWorkflowRunValidation(deps.contract, payload);
    if (!verification.ok) {
      return {
        status: 202,
        body: { accepted: true, ignored: "validation", reason: verification.reason },
      };
    }
    const outcome = verification.outcome;
    const updated = deps.queue.recordValidationCheck({
      repositoryId: outcome.repositoryId,
      prNumber: outcome.prNumber,
      headSha: outcome.headSha,
      checkName: outcome.check.name,
      passed: outcome.passed,
      failureReason: outcome.failureReason,
      runUrl: outcome.runUrl,
      requiredChecks: deps.contract.requiredChecks.map((entry) => entry.name),
      now,
    });
    return {
      status: 202,
      body: {
        accepted: true,
        validation: outcome.check.name,
        applied: updated !== null,
      },
    };
  }
  if (event === "pull_request") {
    const sender = payload["sender"];
    if (isBotSender(sender)) {
      return { status: 202, body: { accepted: true, ignored: "bot" } };
    }
    const actor = actorFromSender(sender);
    const rawPr = payload["pull_request"];
    if (!actor || !isRecord(rawPr)) {
      return { status: 202, body: { accepted: true, ignored: "actor" } };
    }
    let pr: GitHubPullRequest;
    try {
      pr = parsePullRequestRecord(repository.id, repository.name, rawPr);
    } catch (error) {
      if (error instanceof PreviewError) {
        return { status: 202, body: { accepted: true, ignored: "pr" } };
      }
      throw error;
    }
    if (action === "labeled" || action === "unlabeled") {
      const label = payload["label"];
      if (!isRecord(label) || label["name"] !== deps.contract.label) {
        return { status: 202, body: { accepted: true, ignored: "label" } };
      }
      if (action === "labeled") {
        if (pr.state === "open" && !pr.merged && pr.baseRef === deps.contract.targetBranch) {
          subscribeFromPr(deps.queue, repository.id, repository.name, pr, actor, "label", now);
          deps.queue.recordUserActivity({
            repositoryId: repository.id,
            prNumber: pr.number,
            actorId: actor.id,
            now,
          });
        }
      } else {
        deps.queue.stopPreview({
          repositoryId: repository.id,
          prNumber: pr.number,
          reason: "stop",
          actorId: actor.id,
          actorLogin: actor.login,
          now,
        });
      }
      return { status: 202, body: { accepted: true, label: action } };
    }
    if (action === "synchronize") {
      deps.queue.recordPush({
        repositoryId: repository.id,
        prNumber: pr.number,
        headSha: pr.headSha,
        baseSha: pr.baseSha,
        headRepositoryId: pr.headRepositoryId,
        headRepository: pr.headRepository,
        isFork: isForkPullRequest(repository.id, pr),
        targetBranch: pr.baseRef,
        actorId: actor.id,
        actorLogin: actor.login,
        now,
      });
      return { status: 202, body: { accepted: true, action: "push" } };
    }
    if (action === "closed") {
      deps.queue.stopPreview({
        repositoryId: repository.id,
        prNumber: pr.number,
        reason: pr.merged ? "merged" : "closed",
        actorId: actor.id,
        actorLogin: actor.login,
        now,
      });
      return { status: 202, body: { accepted: true, action: "closed" } };
    }
    if (action === "edited" && pr.baseRef !== deps.contract.targetBranch) {
      deps.queue.stopPreview({
        repositoryId: repository.id,
        prNumber: pr.number,
        reason: "target_changed",
        actorId: actor.id,
        actorLogin: actor.login,
        now,
      });
      return { status: 202, body: { accepted: true, action: "target_changed" } };
    }
    return { status: 202, body: { accepted: true, ignored: action || "pull_request" } };
  }
  return { status: 202, body: { accepted: true, ignored: "event" } };
}

function parseOutboxPayload(entry: OutboxEntry): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(entry.payloadJson);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export async function flushPreviewOutbox(input: {
  queue: PreviewQueueStore;
  contract: PreviewContract;
  api: PreviewGitHubApi;
  now?: (() => Date) | undefined;
  limit?: number | undefined;
}): Promise<{ sent: number; failed: number; skipped: number }> {
  const now = (input.now ?? (() => new Date()))();
  let sent = 0;
  let failed = 0;
  let skipped = 0;
  const entries = input.queue.listPendingOutbox(input.limit ?? 50);
  for (const entry of entries) {
    const repository = input.queue.repositoryFullName(entry.repositoryId);
    if (!repository) {
      input.queue.markOutboxFailed(entry.dedupeKey, "Repository tidak ditemukan", now);
      failed += 1;
      continue;
    }
    try {
      if (entry.kind === "label_add") {
        await input.api.addLabel(repository, entry.prNumber, input.contract.label);
        input.queue.markOutboxSent(entry.dedupeKey, now);
        sent += 1;
        continue;
      }
      if (entry.kind === "label_remove") {
        await input.api.removeLabel(repository, entry.prNumber, input.contract.label);
        input.queue.markOutboxSent(entry.dedupeKey, now);
        sent += 1;
        continue;
      }
      if (entry.kind === "comment_update") {
        const body = renderPreviewComment(
          input.queue,
          input.contract,
          entry.repositoryId,
          entry.prNumber,
        );
        if (body === null) {
          input.queue.markOutboxSent(entry.dedupeKey, now);
          skipped += 1;
          continue;
        }
        const subscription = input.queue.getSubscription(entry.repositoryId, entry.prNumber);
        if (!subscription) {
          input.queue.markOutboxSent(entry.dedupeKey, now);
          skipped += 1;
          continue;
        }
        if (subscription.commentId === null) {
          const created = await input.api.createComment(repository, entry.prNumber, body);
          input.queue.setCommentId(entry.repositoryId, entry.prNumber, created.id);
        } else {
          await input.api.updateComment(repository, subscription.commentId, body);
        }
        input.queue.markOutboxSent(entry.dedupeKey, now);
        sent += 1;
        continue;
      }
      const payload = parseOutboxPayload(entry);
      if (!payload) {
        input.queue.markOutboxFailed(entry.dedupeKey, "Payload deployment tidak valid", now);
        failed += 1;
        continue;
      }
      const action = payload["action"];
      if (action === "create") {
        const sessionId = payload["sessionId"];
        const generation = payload["generation"];
        const ref = payload["ref"];
        const environment = payload["environment"];
        if (
          typeof sessionId !== "number" ||
          typeof generation !== "number" ||
          typeof ref !== "string" ||
          !/^[0-9a-f]{40}$/.test(ref) ||
          typeof environment !== "string"
        ) {
          input.queue.markOutboxFailed(
            entry.dedupeKey,
            "Payload create deployment tidak valid",
            now,
          );
          failed += 1;
          continue;
        }
        const session = input.queue.getSession(sessionId);
        if (
          !session ||
          session.generation !== generation ||
          session.status === "cleaned" ||
          session.status === "failed"
        ) {
          input.queue.markOutboxSent(entry.dedupeKey, now);
          skipped += 1;
          continue;
        }
        const created = await input.api.createDeployment({
          repository,
          ref,
          environment,
          description: "Preview sementara nonproduksi",
        });
        input.queue.setSessionDeploymentId(session.id, created.id);
        input.queue.markOutboxSent(entry.dedupeKey, now, { ...payload, deploymentId: created.id });
        sent += 1;
        continue;
      }
      if (action === "status") {
        const sessionId = payload["sessionId"];
        const generation = payload["generation"];
        const state = payload["state"];
        const environmentUrl = payload["environmentUrl"];
        if (
          typeof state !== "string" ||
          !["success", "inactive", "failure", "in_progress"].includes(state)
        ) {
          input.queue.markOutboxFailed(entry.dedupeKey, "State deployment tidak valid", now);
          failed += 1;
          continue;
        }
        const session = typeof sessionId === "number" ? input.queue.getSession(sessionId) : null;
        if (
          state !== "inactive" &&
          (!session ||
            typeof generation !== "number" ||
            session.generation !== generation ||
            session.status !== "ready")
        ) {
          input.queue.markOutboxSent(entry.dedupeKey, now);
          skipped += 1;
          continue;
        }
        const deploymentIdRaw =
          typeof payload["deploymentId"] === "number"
            ? payload["deploymentId"]
            : (session?.deploymentId ?? null);
        if (deploymentIdRaw === null) {
          input.queue.markOutboxFailed(entry.dedupeKey, "Deployment belum tersedia", now);
          failed += 1;
          continue;
        }
        const deploymentStates: readonly ("success" | "inactive" | "failure" | "in_progress")[] = [
          "success",
          "inactive",
          "failure",
          "in_progress",
        ];
        const deploymentState = deploymentStates.find((candidateState) => candidateState === state);
        if (deploymentState === undefined) {
          input.queue.markOutboxFailed(entry.dedupeKey, "State deployment tidak dikenal", now);
          failed += 1;
          continue;
        }
        await input.api.createDeploymentStatus({
          repository,
          deploymentId: deploymentIdRaw,
          state: deploymentState,
          description:
            state === "success"
              ? "Preview siap dan tautan dipublikasikan"
              : state === "inactive"
                ? "Akses preview dicabut"
                : "Status preview diperbarui",
          environmentUrl:
            state === "success" && typeof environmentUrl === "string" ? environmentUrl : undefined,
        });
        input.queue.markOutboxSent(entry.dedupeKey, now);
        sent += 1;
        continue;
      }
      input.queue.markOutboxSent(entry.dedupeKey, now);
      skipped += 1;
    } catch (error) {
      input.queue.markOutboxFailed(
        entry.dedupeKey,
        error instanceof Error ? error.message : String(error),
        now,
      );
      failed += 1;
    }
  }
  return { sent, failed, skipped };
}

export function createFetchPreviewGitHubApi(options: {
  tokenProvider: (input: { repository: string }) => Promise<string>;
  apiBaseUrl?: string | undefined;
  fetchImpl?: typeof fetch | undefined;
}): PreviewPollerGitHubApi {
  const baseUrl = (options.apiBaseUrl ?? "https://api.github.com").replace(/\/$/, "");
  const fetchImpl = options.fetchImpl ?? fetch;
  async function request(
    repository: string,
    method: string,
    endpoint: string,
    body?: Record<string, unknown>,
    allowNotFound = false,
  ): Promise<unknown> {
    void repository;
    const token = await options.tokenProvider({ repository });
    if (!token) throw new Error("Token GitHub preview tidak tersedia");
    const response = await fetchImpl(`${baseUrl}${endpoint}`, {
      method,
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (allowNotFound && response.status === 404) return null;
    const text = await response.text();
    if (!response.ok) {
      throw new Error(`GitHub API ${String(response.status)}: ${text.slice(0, 200)}`);
    }
    if (!text) return null;
    const parsed: unknown = JSON.parse(text);
    return parsed;
  }
  function readId(value: unknown, label: string): number {
    if (!isRecord(value) || typeof value["id"] !== "number" || !Number.isInteger(value["id"])) {
      throw new Error(`${label} tidak mengembalikan ID`);
    }
    return value["id"];
  }
  function parsePollActor(value: unknown): PreviewPollActor | null {
    if (!isRecord(value)) return null;
    const id = value["id"];
    const login = value["login"];
    const type = value["type"];
    if (
      typeof id !== "number" ||
      !Number.isSafeInteger(id) ||
      id <= 0 ||
      typeof login !== "string" ||
      login.length === 0 ||
      typeof type !== "string"
    ) {
      return null;
    }
    return { id, login, type };
  }
  return {
    async listCommitStatuses(repository, sha, page) {
      const query = new URLSearchParams({ per_page: String(PAGE_SIZE), page: String(page) });
      const parsed = await request(
        repository,
        "GET",
        `/repos/${repository}/commits/${sha}/statuses?${query.toString()}`,
      );
      if (!isUnknownArray(parsed)) return [];
      const statuses: GitHubCommitStatus[] = [];
      for (const entry of parsed) {
        if (!isRecord(entry)) continue;
        const context = entry["context"];
        const state = entry["state"];
        const statusSha = typeof entry["sha"] === "string" ? entry["sha"] : sha;
        if (typeof context !== "string" || typeof state !== "string" || statusSha !== sha) continue;
        const creator = entry["creator"];
        const creatorId =
          isRecord(creator) &&
          typeof creator["id"] === "number" &&
          Number.isSafeInteger(creator["id"]) &&
          creator["id"] > 0
            ? creator["id"]
            : null;
        const creatorLogin =
          isRecord(creator) && typeof creator["login"] === "string" ? creator["login"] : null;
        statuses.push({
          context,
          state,
          sha: statusSha,
          creatorId,
          creatorLogin,
          targetUrl: typeof entry["target_url"] === "string" ? entry["target_url"] : null,
          description: typeof entry["description"] === "string" ? entry["description"] : null,
          updatedAt: typeof entry["updated_at"] === "string" ? entry["updated_at"] : null,
        });
      }
      return statuses;
    },
    async listIssueComments(repository, since, page) {
      const query = new URLSearchParams({
        per_page: String(PAGE_SIZE),
        page: String(page),
        sort: "created",
        direction: "asc",
      });
      if (since !== null) query.set("since", since);
      const parsed = await request(
        repository,
        "GET",
        `/repos/${repository}/issues/comments?${query.toString()}`,
      );
      if (!isUnknownArray(parsed)) return [];
      const comments: PreviewPollComment[] = [];
      for (const entry of parsed) {
        if (!isRecord(entry)) continue;
        const id = entry["id"];
        const body = entry["body"];
        const createdAt = entry["created_at"];
        const updatedAt = entry["updated_at"];
        const actor = parsePollActor(entry["user"]);
        const issueUrl = entry["issue_url"];
        const issueMatch =
          typeof issueUrl === "string" ? /\/issues\/([1-9][0-9]*)$/.exec(issueUrl) : null;
        if (
          typeof id !== "number" ||
          !Number.isSafeInteger(id) ||
          id <= 0 ||
          typeof body !== "string" ||
          typeof createdAt !== "string" ||
          typeof updatedAt !== "string" ||
          actor === null ||
          issueMatch === null ||
          issueMatch[1] === undefined
        ) {
          continue;
        }
        comments.push({
          id,
          prNumber: Number.parseInt(issueMatch[1], 10),
          body,
          createdAt,
          updatedAt,
          actor,
        });
      }
      return comments;
    },
    async listIssueEvents(repository, page) {
      const query = new URLSearchParams({ per_page: String(PAGE_SIZE), page: String(page) });
      const parsed = await request(
        repository,
        "GET",
        `/repos/${repository}/issues/events?${query.toString()}`,
      );
      if (!isUnknownArray(parsed)) return [];
      const events: PreviewPollIssueEvent[] = [];
      for (const entry of parsed) {
        if (!isRecord(entry)) continue;
        const id = entry["id"];
        const event = entry["event"];
        const createdAt = entry["created_at"];
        const actor = parsePollActor(entry["actor"]);
        const issue = entry["issue"];
        const label = entry["label"];
        if (
          typeof id !== "number" ||
          !Number.isSafeInteger(id) ||
          id <= 0 ||
          typeof event !== "string" ||
          typeof createdAt !== "string" ||
          actor === null ||
          !isRecord(issue) ||
          !isRecord(issue["pull_request"])
        ) {
          continue;
        }
        const prNumber = issue["number"];
        if (typeof prNumber !== "number" || !Number.isSafeInteger(prNumber) || prNumber <= 0) {
          continue;
        }
        events.push({
          id,
          event,
          prNumber,
          label: isRecord(label) && typeof label["name"] === "string" ? label["name"] : null,
          createdAt,
          actor,
        });
      }
      return events;
    },
    async listValidationRuns(repository, headSha) {
      const query = new URLSearchParams({
        head_sha: headSha,
        per_page: String(PAGE_SIZE),
      });
      const parsed = await request(
        repository,
        "GET",
        `/repos/${repository}/actions/runs?${query.toString()}`,
      );
      if (!isRecord(parsed) || !isUnknownArray(parsed["workflow_runs"])) return [];
      const payloads: Record<string, unknown>[] = [];
      for (const run of parsed["workflow_runs"]) {
        if (!isRecord(run)) continue;
        const runRepository = isRecord(run["repository"])
          ? run["repository"]
          : { full_name: repository };
        payloads.push({
          action: run["status"] === "completed" ? "completed" : "in_progress",
          repository: runRepository,
          app: isRecord(run["app"]) ? run["app"] : { id: 15368, slug: "github-actions" },
          workflow_run: run,
        });
      }
      return payloads;
    },
    async getRepositoryPermission(repository, login) {
      const parsed = await request(
        repository,
        "GET",
        `/repos/${repository}/collaborators/${encodeURIComponent(login)}/permission`,
      );
      if (!isRecord(parsed)) return { userId: null, role: "none" };
      const user = parsed["user"];
      const userId =
        isRecord(user) &&
        typeof user["id"] === "number" &&
        Number.isSafeInteger(user["id"]) &&
        user["id"] > 0
          ? user["id"]
          : null;
      return {
        userId,
        role: normalizeRepositoryPermission(parsed["role_name"]),
      };
    },
    async getPullRequest(repository, prNumber) {
      const parsed = await request(
        repository,
        "GET",
        `/repos/${repository}/pulls/${String(prNumber)}`,
      );
      if (!isRecord(parsed)) throw new Error("Respons pull request tidak valid");
      return parsePullRequestRecord(0, repository, parsed);
    },
    async createComment(repository, prNumber, body) {
      const parsed = await request(
        repository,
        "POST",
        `/repos/${repository}/issues/${String(prNumber)}/comments`,
        { body },
      );
      return { id: readId(parsed, "Komentar") };
    },
    async updateComment(repository, commentId, body) {
      await request(
        repository,
        "PATCH",
        `/repos/${repository}/issues/comments/${String(commentId)}`,
        {
          body,
        },
      );
    },
    async addLabel(repository, prNumber, label) {
      await request(repository, "POST", `/repos/${repository}/issues/${String(prNumber)}/labels`, {
        labels: [label],
      });
    },
    async removeLabel(repository, prNumber, label) {
      await request(
        repository,
        "DELETE",
        `/repos/${repository}/issues/${String(prNumber)}/labels/${encodeURIComponent(label)}`,
        undefined,
        true,
      );
    },
    async createDeployment(input) {
      const parsed = await request(
        input.repository,
        "POST",
        `/repos/${input.repository}/deployments`,
        {
          ref: input.ref,
          auto_merge: false,
          environment: input.environment,
          transient_environment: true,
          production_environment: false,
          required_contexts: [],
          description: input.description,
        },
      );
      return { id: readId(parsed, "Deployment") };
    },
    async createDeploymentStatus(input) {
      await request(
        input.repository,
        "POST",
        `/repos/${input.repository}/deployments/${String(input.deploymentId)}/statuses`,
        {
          state: input.state,
          description: input.description,
          auto_inactive: true,
          ...(input.environmentUrl ? { environment_url: input.environmentUrl } : {}),
        },
      );
    },
  };
}
