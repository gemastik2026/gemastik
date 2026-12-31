import {
  authorizePreviewCommand,
  parsePreviewCommandDetailed,
  inspectWorkflowRunValidation,
  verifyCommitStatusValidation,
} from "./preview-github.ts";
import type {
  GitHubCommitStatus,
  GitHubPullRequest,
  PreviewCommand,
  PreviewGitHubApi,
  WorkflowRunValidationCandidate,
} from "./preview-github.ts";
import type { PreviewContract } from "./preview-contract.ts";
import { PreviewError } from "./preview-queue.ts";
import type { PreviewQueueStore, PreviewSubscription } from "./preview-queue.ts";

export interface PreviewPollActor {
  id: number;
  login: string;
  type: string;
}

export interface PreviewPollComment {
  id: number;
  prNumber: number;
  body: string;
  createdAt: string;
  updatedAt: string;
  actor: PreviewPollActor;
}

export interface PreviewPollIssueEvent {
  id: number;
  event: string;
  prNumber: number;
  label: string | null;
  createdAt: string;
  actor: PreviewPollActor;
}

export interface PreviewPollerGitHubApi extends PreviewGitHubApi {
  listIssueComments(
    repository: string,
    since: string | null,
    page: number,
  ): Promise<PreviewPollComment[]>;
  listIssueEvents(repository: string, page: number): Promise<PreviewPollIssueEvent[]>;
  listValidationRuns(repository: string, headSha: string): Promise<Record<string, unknown>[]>;
  listCommitStatuses(
    repository: string,
    headSha: string,
    page: number,
  ): Promise<GitHubCommitStatus[]>;
}

export interface PreviewPollSummary {
  repositoryId: number;
  commentsProcessed: number;
  labelsProcessed: number;
  validationsRecorded: number;
  subscriptionsSynced: number;
  errors: string[];
}

const PAGE_SIZE = 100;
const MAX_PAGES = 10;

function isBot(actor: PreviewPollActor): boolean {
  return actor.type === "Bot" || actor.login.endsWith("[bot]");
}

function maxIso(current: string | null, candidate: string): string {
  if (current === null) return candidate;
  return Date.parse(candidate) > Date.parse(current) ? candidate : current;
}

function isIso(value: string): boolean {
  return Number.isFinite(Date.parse(value));
}

function subscriptionActor(subscription: PreviewSubscription): { id: number; login: string } {
  return {
    id: subscription.requestedByActorId,
    login: subscription.requestedByLogin,
  };
}

function ignoreNotFound(error: unknown): void {
  if (!(error instanceof PreviewError)) throw error;
}

function applyCommand(input: {
  contract: PreviewContract;
  queue: PreviewQueueStore;
  repositoryId: number;
  repository: string;
  prNumber: number;
  command: PreviewCommand;
  targetSha: string | null;
  actor: { id: number; login: string };
  pr: GitHubPullRequest;
  now: Date;
}): void {
  const {
    contract,
    queue,
    repositoryId,
    repository,
    prNumber,
    command,
    targetSha,
    actor,
    pr,
    now,
  } = input;
  const valid = pr.state === "open" && !pr.merged && pr.baseRef === contract.targetBranch;
  if (!valid) {
    if (command === "stop") {
      queue.stopPreview({
        repositoryId,
        prNumber,
        reason: pr.merged ? "merged" : pr.state === "closed" ? "closed" : "target_changed",
        actorId: actor.id,
        actorLogin: actor.login,
        now,
      });
    }
    return;
  }
  if (targetSha !== null && targetSha !== pr.headSha) return;
  const isFork = pr.headRepositoryId !== repositoryId;
  const subscribe = (): void => {
    queue.subscribePreview({
      repositoryId,
      repository,
      prNumber,
      headSha: pr.headSha,
      baseSha: pr.baseSha,
      targetBranch: pr.baseRef,
      headRepositoryId: pr.headRepositoryId,
      headRepository: pr.headRepository,
      isFork,
      actorId: actor.id,
      actorLogin: actor.login,
      source: "command",
      now,
    });
  };
  if (command === "preview") {
    subscribe();
    queue.recordUserActivity({ repositoryId, prNumber, actorId: actor.id, now });
  } else if (command === "takeover") {
    const existing = queue.getSubscription(repositoryId, prNumber);
    if (!existing || !existing.active || existing.headSha !== pr.headSha) subscribe();
    queue.recordUserActivity({ repositoryId, prNumber, actorId: actor.id, now });
    try {
      queue.requestTakeover({
        repositoryId,
        prNumber,
        actorId: actor.id,
        actorLogin: actor.login,
        isMaintainer: true,
        now,
      });
    } catch (error) {
      ignoreNotFound(error);
    }
  } else if (command === "extend") {
    queue.recordUserActivity({ repositoryId, prNumber, actorId: actor.id, now });
    try {
      queue.extendPreview({
        repositoryId,
        prNumber,
        actorId: actor.id,
        actorLogin: actor.login,
        extendMs: contract.extendTtlMs,
        now,
      });
    } catch (error) {
      ignoreNotFound(error);
    }
  } else if (command === "rebuild") {
    queue.recordUserActivity({ repositoryId, prNumber, actorId: actor.id, now });
    try {
      queue.rebuildPreview({
        repositoryId,
        prNumber,
        actorId: actor.id,
        actorLogin: actor.login,
        now,
      });
    } catch (error) {
      ignoreNotFound(error);
    }
  } else if (command === "stop") {
    queue.stopPreview({
      repositoryId,
      prNumber,
      reason: "stop",
      actorId: actor.id,
      actorLogin: actor.login,
      now,
    });
  } else {
    queue.recordUserActivity({ repositoryId, prNumber, actorId: actor.id, now });
    try {
      queue.approveFork({
        repositoryId,
        prNumber,
        headSha: pr.headSha,
        approverId: actor.id,
        approverLogin: actor.login,
        isMaintainer: true,
        now,
      });
    } catch (error) {
      ignoreNotFound(error);
    }
  }
}

async function pollComments(input: {
  contract: PreviewContract;
  queue: PreviewQueueStore;
  api: PreviewPollerGitHubApi;
  activation: string;
  now: Date;
  summary: PreviewPollSummary;
}): Promise<void> {
  const { contract, queue, api, activation, now, summary } = input;
  const repositoryId = contract.repositoryId;
  const repository = contract.repository;
  const cursor = queue.getPollCursor(repositoryId, "issue_comments");
  const since = cursor ?? activation;
  let page = 1;
  let nextCursor = cursor;
  for (;;) {
    const items = await api.listIssueComments(repository, since, page);
    for (const item of items) {
      if (!isIso(item.createdAt) || !isIso(item.updatedAt)) continue;
      if (Date.parse(item.createdAt) < Date.parse(activation)) continue;
      if (item.createdAt !== item.updatedAt) continue;
      if (isBot(item.actor)) continue;
      if (!contract.ownerActorIds.includes(item.actor.id)) continue;
      const parsed = parsePreviewCommandDetailed(item.body);
      if (parsed === null) continue;
      const stopMark = queue.getStopMark(repositoryId, item.prNumber);
      if (
        parsed.command !== "stop" &&
        stopMark !== null &&
        Date.parse(item.createdAt) <= Date.parse(stopMark.stoppedAt)
      ) {
        continue;
      }
      const access = await api.getRepositoryPermission(repository, item.actor.login);
      if (!authorizePreviewCommand(contract, parsed.command, access, item.actor.id)) continue;
      const pr = await api.getPullRequest(repository, item.prNumber);
      const commandId = `comment:${String(item.id)}:${item.createdAt}:${parsed.command}`;
      queue.transaction(() => {
        if (!queue.recordPollEvent(repositoryId, "issue_comment", commandId, now)) return;
        if (
          !queue.recordCommand({
            commandId,
            deliveryId: `poll:${String(item.id)}`,
            repositoryId,
            prNumber: item.prNumber,
            commentId: item.id,
            actorId: item.actor.id,
            actorLogin: item.actor.login,
            command: parsed.command,
            headSha: pr.headSha,
            receivedAt: now,
          })
        ) {
          return;
        }
        applyCommand({
          contract,
          queue,
          repositoryId,
          repository,
          prNumber: item.prNumber,
          command: parsed.command,
          targetSha: parsed.targetSha,
          actor: item.actor,
          pr,
          now,
        });
        queue.markCommandProcessed(commandId, now);
        summary.commentsProcessed += 1;
      });
      nextCursor = maxIso(nextCursor, item.updatedAt);
    }
    if (items.length < PAGE_SIZE) break;
    page += 1;
    if (page > MAX_PAGES) break;
  }
  if (nextCursor !== null && nextCursor !== cursor) {
    queue.transaction(() => {
      queue.setPollCursor(repositoryId, "issue_comments", nextCursor, now);
    });
  }
}

async function pollLabels(input: {
  contract: PreviewContract;
  queue: PreviewQueueStore;
  api: PreviewPollerGitHubApi;
  activation: string;
  now: Date;
  summary: PreviewPollSummary;
}): Promise<void> {
  const { contract, queue, api, activation, now, summary } = input;
  const repositoryId = contract.repositoryId;
  const repository = contract.repository;
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const events = await api.listIssueEvents(repository, page);
    for (const event of events) {
      if (!isIso(event.createdAt) || Date.parse(event.createdAt) < Date.parse(activation)) {
        continue;
      }
      if (event.event !== "labeled" && event.event !== "unlabeled") continue;
      if (event.label !== contract.label) continue;
      if (isBot(event.actor) || !contract.ownerActorIds.includes(event.actor.id)) continue;
      if (event.event === "labeled") {
        const stopMark = queue.getStopMark(repositoryId, event.prNumber);
        if (stopMark !== null && Date.parse(event.createdAt) <= Date.parse(stopMark.stoppedAt)) {
          continue;
        }
        const access = await api.getRepositoryPermission(repository, event.actor.login);
        if (!authorizePreviewCommand(contract, "preview", access, event.actor.id)) continue;
        const pr = await api.getPullRequest(repository, event.prNumber);
        const eventId = `label:${String(event.id)}:${event.event}`;
        queue.transaction(() => {
          if (!queue.recordPollEvent(repositoryId, "issue_events", eventId, now)) return;
          if (pr.state === "open" && !pr.merged && pr.baseRef === contract.targetBranch) {
            queue.subscribePreview({
              repositoryId,
              repository,
              prNumber: event.prNumber,
              headSha: pr.headSha,
              baseSha: pr.baseSha,
              targetBranch: pr.baseRef,
              headRepositoryId: pr.headRepositoryId,
              headRepository: pr.headRepository,
              isFork: pr.headRepositoryId !== repositoryId,
              actorId: event.actor.id,
              actorLogin: event.actor.login,
              source: "label",
              now,
            });
            queue.recordUserActivity({
              repositoryId,
              prNumber: event.prNumber,
              actorId: event.actor.id,
              now,
            });
          }
          summary.labelsProcessed += 1;
        });
      } else {
        const eventId = `label:${String(event.id)}:${event.event}`;
        queue.transaction(() => {
          if (!queue.recordPollEvent(repositoryId, "issue_events", eventId, now)) return;
          queue.stopPreview({
            repositoryId,
            prNumber: event.prNumber,
            reason: "stop",
            actorId: event.actor.id,
            actorLogin: event.actor.login,
            now,
          });
          summary.labelsProcessed += 1;
        });
      }
    }
    if (events.length < PAGE_SIZE) break;
  }
}

function compareWorkflowRunOrder(
  left: {
    runNumber: number;
    runAttempt: number;
    runId: number;
  },
  right: {
    runNumber: number;
    runAttempt: number;
    runId: number;
  },
): number {
  const leftKey = left.runNumber > 0 ? left.runNumber : left.runId;
  const rightKey = right.runNumber > 0 ? right.runNumber : right.runId;
  if (leftKey !== rightKey) return leftKey - rightKey;
  if (left.runAttempt !== right.runAttempt) return left.runAttempt - right.runAttempt;
  return left.runId - right.runId;
}
async function syncSubscriptions(input: {
  contract: PreviewContract;
  queue: PreviewQueueStore;
  api: PreviewPollerGitHubApi;
  now: Date;
  summary: PreviewPollSummary;
}): Promise<void> {
  const { contract, queue, api, now, summary } = input;
  const requiredChecks = contract.requiredChecks.map((entry) => entry.name);
  for (const subscription of queue.listSubscriptions()) {
    if (!subscription.active) continue;
    const pr = await api.getPullRequest(contract.repository, subscription.prNumber);
    if (pr.state !== "open" || pr.merged || pr.baseRef !== contract.targetBranch) {
      queue.stopPreview({
        repositoryId: subscription.repositoryId,
        prNumber: subscription.prNumber,
        reason: pr.merged ? "merged" : pr.state === "closed" ? "closed" : "target_changed",
        now,
      });
      summary.subscriptionsSynced += 1;
      continue;
    }
    const actor = subscriptionActor(subscription);
    if (
      pr.headSha !== subscription.headSha ||
      pr.baseSha !== subscription.baseSha ||
      pr.headRepositoryId !== subscription.headRepositoryId ||
      pr.headRepository !== subscription.headRepository
    ) {
      queue.recordPush({
        repositoryId: subscription.repositoryId,
        prNumber: subscription.prNumber,
        headSha: pr.headSha,
        baseSha: pr.baseSha,
        headRepositoryId: pr.headRepositoryId,
        headRepository: pr.headRepository,
        isFork: pr.headRepositoryId !== subscription.repositoryId,
        targetBranch: pr.baseRef,
        actorId: actor.id,
        actorLogin: actor.login,
        now,
      });
    }
    summary.subscriptionsSynced += 1;
    const current = queue.getSubscription(subscription.repositoryId, subscription.prNumber);
    if (!current || !current.active || current.headSha !== pr.headSha) continue;
    const runs = await api.listValidationRuns(contract.repository, pr.headSha);
    const latestByCheck = new Map<string, WorkflowRunValidationCandidate>();
    for (const payload of runs) {
      const inspected = inspectWorkflowRunValidation(contract, payload);
      if (!inspected.ok) continue;
      const candidate = inspected.candidate;
      if (
        candidate.repositoryId !== contract.repositoryId ||
        candidate.prNumber !== subscription.prNumber ||
        candidate.headSha !== pr.headSha ||
        candidate.baseSha !== pr.baseSha
      ) {
        continue;
      }
      const existing = latestByCheck.get(candidate.check.name);
      if (existing === undefined || compareWorkflowRunOrder(candidate, existing) > 0) {
        latestByCheck.set(candidate.check.name, candidate);
      }
    }
    for (const candidate of latestByCheck.values()) {
      if (!candidate.completed) continue;
      const passed = candidate.conclusion === "success";
      queue.recordValidationCheck({
        repositoryId: candidate.repositoryId,
        prNumber: candidate.prNumber,
        headSha: candidate.headSha,
        checkName: candidate.check.name,
        passed,
        failureReason: passed
          ? undefined
          : `Workflow ${candidate.check.name} selesai dengan status ${candidate.conclusion ?? "tidak diketahui"}`,
        runUrl: candidate.runUrl,
        requiredChecks,
        now,
      });
      summary.validationsRecorded += 1;
    }
    for (const check of contract.requiredChecks) {
      if (check.kind !== "commit_status") continue;
      let selected: GitHubCommitStatus | null = null;
      for (let page = 1; page <= MAX_PAGES; page += 1) {
        const statuses = await api.listCommitStatuses(contract.repository, pr.headSha, page);
        for (const status of statuses) {
          if (selected === null && status.context === check.context) selected = status;
        }
        if (statuses.length < PAGE_SIZE) break;
      }
      if (selected === null) continue;
      const verification = verifyCommitStatusValidation(contract, selected, {
        repositoryId: contract.repositoryId,
        repository: contract.repository,
        prNumber: subscription.prNumber,
        headSha: pr.headSha,
        baseSha: pr.baseSha,
      });
      if (!verification.ok) continue;
      const outcome = verification.outcome;
      queue.recordValidationCheck({
        repositoryId: outcome.repositoryId,
        prNumber: outcome.prNumber,
        headSha: outcome.headSha,
        checkName: outcome.check.name,
        passed: outcome.passed,
        failureReason: outcome.failureReason,
        runUrl: outcome.runUrl,
        requiredChecks,
        now,
      });
      summary.validationsRecorded += 1;
    }
  }
}

export async function pollPreviewGitHub(options: {
  contract: PreviewContract;
  queue: PreviewQueueStore;
  api: PreviewPollerGitHubApi;
  now?: Date | undefined;
}): Promise<PreviewPollSummary> {
  const now = options.now ?? new Date();
  const activation = options.queue.ensurePollActivation(options.contract.repositoryId, now);
  const summary: PreviewPollSummary = {
    repositoryId: options.contract.repositoryId,
    commentsProcessed: 0,
    labelsProcessed: 0,
    validationsRecorded: 0,
    subscriptionsSynced: 0,
    errors: [],
  };
  const steps: Array<[string, () => Promise<void>]> = [
    [
      "comments",
      () =>
        pollComments({
          contract: options.contract,
          queue: options.queue,
          api: options.api,
          activation,
          now,
          summary,
        }),
    ],
    [
      "labels",
      () =>
        pollLabels({
          contract: options.contract,
          queue: options.queue,
          api: options.api,
          activation,
          now,
          summary,
        }),
    ],
    [
      "sync",
      () =>
        syncSubscriptions({
          contract: options.contract,
          queue: options.queue,
          api: options.api,
          now,
          summary,
        }),
    ],
  ];
  for (const [label, step] of steps) {
    try {
      await step();
    } catch (error) {
      summary.errors.push(`${label}:${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return summary;
}
