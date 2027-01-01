import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { SQLOutputValue } from "node:sqlite";
import { isValidHostname, sha256Text, stableDigest } from "./util.ts";

const SHA_PATTERN = /^[0-9a-f]{40}$/;
const REPOSITORY_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const ACTIVE_SESSION_STATUSES: readonly PreviewSessionStatus[] = [
  "reserved",
  "provisioning",
  "ready",
  "stopping",
  "cleaning",
];
const STOP_REASONS: readonly StopReason[] = [
  "stop",
  "closed",
  "merged",
  "target_changed",
  "expired",
  "idle",
  "nightly_preempt",
  "takeover",
  "upgrade",
  "rebuild",
  "start_failed",
  "restart_reconcile",
];

export type PreviewErrorCode =
  | "invalid"
  | "not_found"
  | "conflict"
  | "forbidden"
  | "stale_generation"
  | "slot_blocked"
  | "not_active";

export class PreviewError extends Error {
  readonly code: PreviewErrorCode;
  constructor(code: PreviewErrorCode, message: string) {
    super(message);
    this.name = "PreviewError";
    this.code = code;
  }
}

export type PreviewSessionKind = "preview" | "nightly";
export type PreviewSessionStatus =
  "reserved" | "provisioning" | "ready" | "stopping" | "cleaning" | "cleaned" | "failed";
export type CandidateState = "waiting_ci" | "ci_passed" | "ci_failed";
export type StopReason =
  | "stop"
  | "closed"
  | "merged"
  | "target_changed"
  | "expired"
  | "idle"
  | "nightly_preempt"
  | "takeover"
  | "upgrade"
  | "rebuild"
  | "start_failed"
  | "restart_reconcile";

export interface PreviewSubscription {
  repositoryId: number;
  repository: string;
  prNumber: number;
  active: boolean;
  targetBranch: string;
  headSha: string;
  baseSha: string;
  headRepositoryId: number;
  headRepository: string;
  isFork: boolean;
  requestSource: "label" | "command" | "rebuild" | "restore";
  requestedByActorId: number;
  requestedByLogin: string;
  requestedAt: string;
  candidateState: CandidateState;
  candidateReadyAt: string | null;
  failureReason: string | null;
  runUrl: string | null;
  generation: number;
  activeSessionId: number | null;
  firstReadyAt: string | null;
  expiresAt: string | null;
  maxExpiresAt: string | null;
  lastActivityAt: string;
  restoreEligible: boolean;
  restoreExpiresAt: string | null;
  restoreMaxExpiresAt: string | null;
  commentId: number | null;
}

export interface PreviewSession {
  id: number;
  kind: PreviewSessionKind;
  generation: number;
  status: PreviewSessionStatus;
  repositoryId: number;
  repository: string;
  prNumber: number | null;
  subscriptionKey: string | null;
  candidateSha: string;
  baseSha: string | null;
  environment: string | null;
  platformHostname: string | null;
  ppidHostname: string | null;
  deploymentId: number | null;
  owner: string;
  hostLockRunKey: string;
  hostLockOwner: string;
  reservationId: number | null;
  runId: number | null;
  runAttempt: number | null;
  workflowRef: string | null;
  actorId: number | null;
  actorLogin: string | null;
  stopReason: StopReason | null;
  stopRequestedAt: string | null;
  failureReason: string | null;
  runUrl: string | null;
  createdAt: string;
  updatedAt: string;
  readyAt: string | null;
  expiresAt: string | null;
  maxExpiresAt: string | null;
  lastActivityAt: string | null;
  cleanupStartedAt: string | null;
  cleanedAt: string | null;
  cleanupAttempts: number;
  lastError: string | null;
}

export interface TakeoverRequest {
  id: number;
  repositoryId: number;
  prNumber: number;
  targetSha: string;
  actorId: number;
  actorLogin: string;
  replacedSessionId: number;
  replacedSessionGeneration: number;
  status: "pending" | "consumed" | "cancelled";
  requestedAt: string;
  resolvedAt: string | null;
}

export interface NightlyReservation {
  id: number;
  repositoryId: number;
  repository: string;
  runId: number;
  runAttempt: number;
  candidateSha: string;
  expectedMainSha: string;
  status: "waiting" | "granted" | "active" | "released" | "cancelled";
  createdAt: string;
  grantedAt: string | null;
  sessionId: number | null;
  expiresAt: string | null;
}

export interface ForkApproval {
  repositoryId: number;
  prNumber: number;
  headSha: string;
  approverId: number;
  approverLogin: string;
  approvedAt: string;
  status: "approved" | "revoked";
}

export interface OutboxEntry {
  dedupeKey: string;
  kind: "label_add" | "label_remove" | "comment_update" | "deployment_status";
  repositoryId: number;
  prNumber: number;
  payloadJson: string;
  attempts: number;
  status: "pending" | "sent" | "failed";
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
  sentAt: string | null;
}

export interface PreviewRoute {
  hostname: string;
  sessionId: number;
  generation: number;
  service: "platform" | "ppid-gateway";
  target: string;
  state: "active" | "revoked";
  revokedStatus: 404 | 410;
  createdAt: string;
  updatedAt: string;
}

export interface PreviewSubscriptionInput {
  repositoryId: number;
  repository: string;
  prNumber: number;
  headSha: string;
  baseSha: string;
  targetBranch: string;
  headRepositoryId: number;
  headRepository: string;
  isFork: boolean;
  actorId: number;
  actorLogin: string;
  source: "label" | "command";
  now: Date;
}

export interface PreviewQueueOptions {
  stateRoot: string;
  now?: (() => Date) | undefined;
}

function parseStopReason(value: string | null): StopReason | null {
  if (value === null) return null;
  const matched = STOP_REASONS.find((reason) => reason === value);
  if (!matched) fail("invalid", "stop_reason sesi tidak valid");
  return matched;
}

function fail(code: PreviewErrorCode, message: string): never {
  throw new PreviewError(code, message);
}

function requirePositiveInt(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    fail("invalid", `${label} tidak valid`);
  }
  return value;
}

function requireSha(value: unknown, label: string): string {
  if (typeof value !== "string" || !SHA_PATTERN.test(value)) {
    fail("invalid", `${label} tidak valid`);
  }
  return value;
}

function requireRepository(value: unknown, label: string): string {
  if (typeof value !== "string" || !REPOSITORY_PATTERN.test(value)) {
    fail("invalid", `${label} tidak valid`);
  }
  return value;
}

function iso(value: Date): string {
  return value.toISOString();
}

function subscriptionKey(repositoryId: number, prNumber: number): string {
  return `${String(repositoryId)}:${String(prNumber)}`;
}

function rowString(row: Record<string, SQLOutputValue>, key: string): string {
  const value = row[key];
  if (typeof value !== "string") fail("invalid", `Kolom ${key} antrean preview tidak valid`);
  return value;
}

function rowNullableString(row: Record<string, SQLOutputValue>, key: string): string | null {
  const value = row[key];
  if (value === null) return null;
  if (typeof value !== "string") fail("invalid", `Kolom ${key} antrean preview tidak valid`);
  return value;
}

function rowNumber(row: Record<string, SQLOutputValue>, key: string): number {
  const value = row[key];
  if (typeof value === "number") return value;
  if (typeof value === "bigint") return Number(value);
  fail("invalid", `Kolom ${key} antrean preview tidak valid`);
}

function rowNullableNumber(row: Record<string, SQLOutputValue>, key: string): number | null {
  const value = row[key];
  if (value === null) return null;
  if (typeof value === "number") return value;
  if (typeof value === "bigint") return Number(value);
  fail("invalid", `Kolom ${key} antrean preview tidak valid`);
}

function rowBoolean(row: Record<string, SQLOutputValue>, key: string): boolean {
  return rowNumber(row, key) !== 0;
}

function mapSubscription(row: Record<string, SQLOutputValue>): PreviewSubscription {
  const candidateState = rowString(row, "candidate_state");
  if (
    candidateState !== "waiting_ci" &&
    candidateState !== "ci_passed" &&
    candidateState !== "ci_failed"
  ) {
    fail("invalid", "candidate_state tidak valid");
  }
  const requestSource = rowString(row, "request_source");
  if (
    requestSource !== "label" &&
    requestSource !== "command" &&
    requestSource !== "rebuild" &&
    requestSource !== "restore"
  ) {
    fail("invalid", "request_source tidak valid");
  }
  return {
    repositoryId: rowNumber(row, "repository_id"),
    repository: rowString(row, "repository"),
    prNumber: rowNumber(row, "pr_number"),
    active: rowBoolean(row, "active"),
    targetBranch: rowString(row, "target_branch"),
    headSha: rowString(row, "head_sha"),
    baseSha: rowString(row, "base_sha"),
    headRepositoryId: rowNumber(row, "head_repository_id"),
    headRepository: rowString(row, "head_repository"),
    isFork: rowBoolean(row, "is_fork"),
    requestSource,
    requestedByActorId: rowNumber(row, "requested_by_actor_id"),
    requestedByLogin: rowString(row, "requested_by_login"),
    requestedAt: rowString(row, "requested_at"),
    candidateState,
    candidateReadyAt: rowNullableString(row, "candidate_ready_at"),
    failureReason: rowNullableString(row, "failure_reason"),
    runUrl: rowNullableString(row, "run_url"),
    generation: rowNumber(row, "generation"),
    activeSessionId: rowNullableNumber(row, "active_session_id"),
    firstReadyAt: rowNullableString(row, "first_ready_at"),
    expiresAt: rowNullableString(row, "expires_at"),
    maxExpiresAt: rowNullableString(row, "max_expires_at"),
    lastActivityAt: rowString(row, "last_activity_at"),
    restoreEligible: rowBoolean(row, "restore_eligible"),
    restoreExpiresAt: rowNullableString(row, "restore_expires_at"),
    restoreMaxExpiresAt: rowNullableString(row, "restore_max_expires_at"),
    commentId: rowNullableNumber(row, "comment_id"),
  };
}

function mapSession(row: Record<string, SQLOutputValue>): PreviewSession {
  const kind = rowString(row, "kind");
  if (kind !== "preview" && kind !== "nightly") fail("invalid", "kind sesi tidak valid");
  const status = rowString(row, "status");
  if (
    status !== "reserved" &&
    status !== "provisioning" &&
    status !== "ready" &&
    status !== "stopping" &&
    status !== "cleaning" &&
    status !== "cleaned" &&
    status !== "failed"
  ) {
    fail("invalid", "status sesi tidak valid");
  }
  const stopReason = rowNullableString(row, "stop_reason");
  return {
    id: rowNumber(row, "id"),
    kind,
    generation: rowNumber(row, "generation"),
    status,
    repositoryId: rowNumber(row, "repository_id"),
    repository: rowString(row, "repository"),
    prNumber: rowNullableNumber(row, "pr_number"),
    subscriptionKey: rowNullableString(row, "subscription_key"),
    candidateSha: rowString(row, "candidate_sha"),
    baseSha: rowNullableString(row, "base_sha"),
    environment: rowNullableString(row, "environment"),
    platformHostname: rowNullableString(row, "platform_hostname"),
    ppidHostname: rowNullableString(row, "ppid_hostname"),
    deploymentId: rowNullableNumber(row, "deployment_id"),
    owner: rowString(row, "owner"),
    hostLockRunKey: rowString(row, "host_lock_run_key"),
    hostLockOwner: rowString(row, "host_lock_owner"),
    reservationId: rowNullableNumber(row, "reservation_id"),
    runId: rowNullableNumber(row, "run_id"),
    runAttempt: rowNullableNumber(row, "run_attempt"),
    workflowRef: rowNullableString(row, "workflow_ref"),
    actorId: rowNullableNumber(row, "actor_id"),
    actorLogin: rowNullableString(row, "actor_login"),
    stopReason: parseStopReason(stopReason),
    stopRequestedAt: rowNullableString(row, "stop_requested_at"),
    failureReason: rowNullableString(row, "failure_reason"),
    runUrl: rowNullableString(row, "run_url"),
    createdAt: rowString(row, "created_at"),
    updatedAt: rowString(row, "updated_at"),
    readyAt: rowNullableString(row, "ready_at"),
    expiresAt: rowNullableString(row, "expires_at"),
    maxExpiresAt: rowNullableString(row, "max_expires_at"),
    lastActivityAt: rowNullableString(row, "last_activity_at"),
    cleanupStartedAt: rowNullableString(row, "cleanup_started_at"),
    cleanedAt: rowNullableString(row, "cleaned_at"),
    cleanupAttempts: rowNumber(row, "cleanup_attempts"),
    lastError: rowNullableString(row, "last_error"),
  };
}

function mapTakeover(row: Record<string, SQLOutputValue>): TakeoverRequest {
  const status = rowString(row, "status");
  if (status !== "pending" && status !== "consumed" && status !== "cancelled") {
    fail("invalid", "status takeover tidak valid");
  }
  return {
    id: rowNumber(row, "id"),
    repositoryId: rowNumber(row, "repository_id"),
    prNumber: rowNumber(row, "pr_number"),
    targetSha: rowString(row, "target_sha"),
    actorId: rowNumber(row, "actor_id"),
    actorLogin: rowString(row, "actor_login"),
    replacedSessionId: rowNumber(row, "replaced_session_id"),
    replacedSessionGeneration: rowNumber(row, "replaced_session_generation"),
    status,
    requestedAt: rowString(row, "requested_at"),
    resolvedAt: rowNullableString(row, "resolved_at"),
  };
}

function mapReservation(row: Record<string, SQLOutputValue>): NightlyReservation {
  const status = rowString(row, "status");
  if (
    status !== "waiting" &&
    status !== "granted" &&
    status !== "active" &&
    status !== "released" &&
    status !== "cancelled"
  ) {
    fail("invalid", "status reservasi nightly tidak valid");
  }
  return {
    id: rowNumber(row, "id"),
    repositoryId: rowNumber(row, "repository_id"),
    repository: rowString(row, "repository"),
    runId: rowNumber(row, "run_id"),
    runAttempt: rowNumber(row, "run_attempt"),
    candidateSha: rowString(row, "candidate_sha"),
    expectedMainSha: rowString(row, "expected_main_sha"),
    status,
    createdAt: rowString(row, "created_at"),
    grantedAt: rowNullableString(row, "granted_at"),
    sessionId: rowNullableNumber(row, "session_id"),
    expiresAt: rowNullableString(row, "expires_at"),
  };
}

function mapOutbox(row: Record<string, SQLOutputValue>): OutboxEntry {
  const kind = rowString(row, "kind");
  if (
    kind !== "label_add" &&
    kind !== "label_remove" &&
    kind !== "comment_update" &&
    kind !== "deployment_status"
  ) {
    fail("invalid", "kind outbox tidak valid");
  }
  const status = rowString(row, "status");
  if (status !== "pending" && status !== "sent" && status !== "failed") {
    fail("invalid", "status outbox tidak valid");
  }
  return {
    dedupeKey: rowString(row, "dedupe_key"),
    kind,
    repositoryId: rowNumber(row, "repository_id"),
    prNumber: rowNumber(row, "pr_number"),
    payloadJson: rowString(row, "payload_json"),
    attempts: rowNumber(row, "attempts"),
    status,
    lastError: rowNullableString(row, "last_error"),
    createdAt: rowString(row, "created_at"),
    updatedAt: rowString(row, "updated_at"),
    sentAt: rowNullableString(row, "sent_at"),
  };
}

function mapRoute(row: Record<string, SQLOutputValue>): PreviewRoute {
  const service = rowString(row, "service");
  if (service !== "platform" && service !== "ppid-gateway")
    fail("invalid", "service rute tidak valid");
  const state = rowString(row, "state");
  if (state !== "active" && state !== "revoked") fail("invalid", "state rute tidak valid");
  const revokedStatus = rowNumber(row, "revoked_status");
  if (revokedStatus !== 404 && revokedStatus !== 410) fail("invalid", "revoked_status tidak valid");
  return {
    hostname: rowString(row, "hostname"),
    sessionId: rowNumber(row, "session_id"),
    generation: rowNumber(row, "generation"),
    service,
    target: rowString(row, "target"),
    state,
    revokedStatus,
    createdAt: rowString(row, "created_at"),
    updatedAt: rowString(row, "updated_at"),
  };
}

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS preview_subscriptions (
  repository_id INTEGER NOT NULL,
  repository TEXT NOT NULL,
  pr_number INTEGER NOT NULL,
  active INTEGER NOT NULL,
  target_branch TEXT NOT NULL,
  head_sha TEXT NOT NULL,
  base_sha TEXT NOT NULL,
  head_repository_id INTEGER NOT NULL,
  head_repository TEXT NOT NULL,
  is_fork INTEGER NOT NULL,
  request_source TEXT NOT NULL,
  requested_by_actor_id INTEGER NOT NULL,
  requested_by_login TEXT NOT NULL,
  requested_at TEXT NOT NULL,
  candidate_state TEXT NOT NULL,
  candidate_ready_at TEXT,
  failure_reason TEXT,
  run_url TEXT,
  generation INTEGER NOT NULL,
  active_session_id INTEGER,
  first_ready_at TEXT,
  expires_at TEXT,
  max_expires_at TEXT,
  last_activity_at TEXT NOT NULL,
  restore_eligible INTEGER NOT NULL DEFAULT 0,
  restore_expires_at TEXT,
  restore_max_expires_at TEXT,
  comment_id INTEGER,
  PRIMARY KEY (repository_id, pr_number)
);
CREATE TABLE IF NOT EXISTS preview_sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  generation INTEGER NOT NULL,
  status TEXT NOT NULL,
  repository_id INTEGER NOT NULL,
  repository TEXT NOT NULL,
  pr_number INTEGER,
  subscription_key TEXT,
  candidate_sha TEXT NOT NULL,
  base_sha TEXT,
  environment TEXT,
  platform_hostname TEXT,
  ppid_hostname TEXT,
  deployment_id INTEGER,
  owner TEXT NOT NULL,
  host_lock_run_key TEXT NOT NULL,
  host_lock_owner TEXT NOT NULL,
  reservation_id INTEGER,
  run_id INTEGER,
  run_attempt INTEGER,
  workflow_ref TEXT,
  actor_id INTEGER,
  actor_login TEXT,
  stop_reason TEXT,
  stop_requested_at TEXT,
  failure_reason TEXT,
  run_url TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  ready_at TEXT,
  expires_at TEXT,
  max_expires_at TEXT,
  last_activity_at TEXT,
  cleanup_started_at TEXT,
  cleaned_at TEXT,
  cleanup_attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS preview_sessions_single_slot
  ON preview_sessions((1))
  WHERE status IN ('reserved', 'provisioning', 'ready', 'stopping', 'cleaning');
CREATE TABLE IF NOT EXISTS takeover_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  repository_id INTEGER NOT NULL,
  pr_number INTEGER NOT NULL,
  target_sha TEXT NOT NULL,
  actor_id INTEGER NOT NULL,
  actor_login TEXT NOT NULL,
  replaced_session_id INTEGER NOT NULL,
  replaced_session_generation INTEGER NOT NULL,
  status TEXT NOT NULL,
  requested_at TEXT NOT NULL,
  resolved_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS takeover_requests_one_pending
  ON takeover_requests(repository_id, pr_number)
  WHERE status = 'pending';
CREATE TABLE IF NOT EXISTS nightly_reservations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  repository_id INTEGER NOT NULL,
  repository TEXT NOT NULL,
  run_id INTEGER NOT NULL,
  run_attempt INTEGER NOT NULL,
  candidate_sha TEXT NOT NULL,
  expected_main_sha TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at TEXT NOT NULL,
  granted_at TEXT,
  session_id INTEGER,
  expires_at TEXT,
  cleanup_ok INTEGER,
  cleanup_residue TEXT,
  UNIQUE (repository_id, run_id, run_attempt)
);
CREATE TABLE IF NOT EXISTS fork_approvals (
  repository_id INTEGER NOT NULL,
  pr_number INTEGER NOT NULL,
  head_sha TEXT NOT NULL,
  approver_id INTEGER NOT NULL,
  approver_login TEXT NOT NULL,
  approved_at TEXT NOT NULL,
  status TEXT NOT NULL,
  PRIMARY KEY (repository_id, pr_number, head_sha)
);
CREATE TABLE IF NOT EXISTS activity_streams (
  session_id INTEGER NOT NULL,
  generation INTEGER NOT NULL,
  stream_id TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  PRIMARY KEY (session_id, generation, stream_id)
);
CREATE TABLE IF NOT EXISTS github_deliveries (
  delivery_id TEXT PRIMARY KEY,
  event TEXT NOT NULL,
  action TEXT NOT NULL,
  payload_digest TEXT NOT NULL,
  received_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS github_commands (
  command_id TEXT PRIMARY KEY,
  delivery_id TEXT,
  repository_id INTEGER NOT NULL,
  pr_number INTEGER NOT NULL,
  comment_id INTEGER,
  actor_id INTEGER NOT NULL,
  actor_login TEXT NOT NULL,
  command TEXT NOT NULL,
  head_sha TEXT NOT NULL,
  received_at TEXT NOT NULL,
  processed_at TEXT
);
CREATE TABLE IF NOT EXISTS github_poll_cursors (
  repository_id INTEGER NOT NULL,
  source TEXT NOT NULL,
  cursor TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (repository_id, source)
);
CREATE TABLE IF NOT EXISTS github_poll_events (
  repository_id INTEGER NOT NULL,
  source TEXT NOT NULL,
  event_id TEXT NOT NULL,
  received_at TEXT NOT NULL,
  PRIMARY KEY (repository_id, source, event_id)
);
CREATE TABLE IF NOT EXISTS preview_stop_marks (
  repository_id INTEGER NOT NULL,
  pr_number INTEGER NOT NULL,
  stopped_at TEXT NOT NULL,
  reason TEXT NOT NULL,
  PRIMARY KEY (repository_id, pr_number)
);
CREATE TABLE IF NOT EXISTS github_outbox (
  dedupe_key TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  repository_id INTEGER NOT NULL,
  pr_number INTEGER NOT NULL,
  payload_json TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  sent_at TEXT
);
CREATE TABLE IF NOT EXISTS preview_routes (
  hostname TEXT PRIMARY KEY,
  session_id INTEGER NOT NULL,
  generation INTEGER NOT NULL,
  service TEXT NOT NULL,
  target TEXT NOT NULL,
  state TEXT NOT NULL,
  revoked_status INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS validation_checks (
  repository_id INTEGER NOT NULL,
  pr_number INTEGER NOT NULL,
  head_sha TEXT NOT NULL,
  base_sha TEXT NOT NULL DEFAULT '',
  check_name TEXT NOT NULL,
  passed INTEGER NOT NULL,
  failure_reason TEXT,
  run_url TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (repository_id, pr_number, head_sha, check_name)
);
CREATE TABLE IF NOT EXISTS preview_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  occurred_at TEXT NOT NULL,
  kind TEXT NOT NULL,
  session_id INTEGER,
  generation INTEGER,
  repository_id INTEGER,
  pr_number INTEGER,
  detail_json TEXT NOT NULL
);
`;

export class PreviewQueueStore {
  readonly stateRoot: string;
  readonly databaseFile: string;
  private readonly db: DatabaseSync;
  private readonly now: () => Date;
  private transactionDepth = 0;

  constructor(options: PreviewQueueOptions) {
    this.stateRoot = path.resolve(options.stateRoot);
    mkdirSync(path.join(this.stateRoot, "preview"), { recursive: true, mode: 0o700 });
    this.databaseFile = path.join(this.stateRoot, "preview", "queue.sqlite3");
    this.db = new DatabaseSync(this.databaseFile);
    this.now = options.now ?? (() => new Date());
    this.db.exec(
      "PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 10000;",
    );
    this.db.exec(SCHEMA_SQL);
    const validationColumns = this.db.prepare("PRAGMA table_info(validation_checks)").all();
    if (
      !validationColumns.some(
        (row) => "name" in row && typeof row["name"] === "string" && row["name"] === "base_sha",
      )
    ) {
      this.db.exec("ALTER TABLE validation_checks ADD COLUMN base_sha TEXT NOT NULL DEFAULT ''");
    }
    this.setMetaIfAbsent("schemaVersion", "1");
    this.setMetaIfAbsent("slotBlocked", "0");
    this.setMetaIfAbsent("generation", "0");
  }

  close(): void {
    this.db.close();
  }

  transaction<T>(callback: () => T): T {
    if (this.transactionDepth > 0) return callback();
    this.transactionDepth = 1;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = callback();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    } finally {
      this.transactionDepth = 0;
    }
  }

  private setMetaIfAbsent(key: string, value: string): void {
    this.db.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)").run(key, value);
  }

  getMeta(key: string): string | null {
    const row = this.db.prepare("SELECT value FROM meta WHERE key = ?").get(key);
    return row === undefined ? null : rowString(row, "value");
  }

  private setMeta(key: string, value: string): void {
    this.db
      .prepare(
        "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      )
      .run(key, value);
  }

  private nextGeneration(): number {
    const current = Number(this.getMeta("generation") ?? "0");
    if (!Number.isSafeInteger(current) || current < 0) fail("invalid", "Generasi antrean rusak");
    const next = current + 1;
    this.setMeta("generation", String(next));
    return next;
  }

  isSlotBlocked(): boolean {
    return this.getMeta("slotBlocked") === "1";
  }

  slotBlockReason(): string | null {
    return this.getMeta("slotBlockedReason");
  }

  blockSlot(sessionId: number | null, reason: string): void {
    this.setMeta("slotBlocked", "1");
    this.setMeta("slotBlockedSession", sessionId === null ? "" : String(sessionId));
    this.setMeta("slotBlockedReason", reason);
  }

  clearSlotBlock(): void {
    this.setMeta("slotBlocked", "0");
    this.setMeta("slotBlockedSession", "");
    this.setMeta("slotBlockedReason", "");
  }

  recordEvent(
    kind: string,
    detail: Record<string, unknown>,
    context: {
      sessionId?: number | null | undefined;
      generation?: number | null | undefined;
      repositoryId?: number | null | undefined;
      prNumber?: number | null | undefined;
      now?: Date | undefined;
    } = {},
  ): void {
    const occurredAt = iso(context.now ?? this.now());
    this.db
      .prepare(
        "INSERT INTO preview_events (occurred_at, kind, session_id, generation, repository_id, pr_number, detail_json) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        occurredAt,
        kind,
        context.sessionId ?? null,
        context.generation ?? null,
        context.repositoryId ?? null,
        context.prNumber ?? null,
        JSON.stringify(detail),
      );
  }

  listEvents(limit = 200): Record<string, unknown>[] {
    const rows = this.db
      .prepare("SELECT * FROM preview_events ORDER BY id DESC LIMIT ?")
      .all(limit);
    return rows.map((row) => ({
      id: rowNumber(row, "id"),
      occurredAt: rowString(row, "occurred_at"),
      kind: rowString(row, "kind"),
      sessionId: rowNullableNumber(row, "session_id"),
      generation: rowNullableNumber(row, "generation"),
      repositoryId: rowNullableNumber(row, "repository_id"),
      prNumber: rowNullableNumber(row, "pr_number"),
      detail: JSON.parse(rowString(row, "detail_json")) as unknown,
    }));
  }

  registerDelivery(
    deliveryId: string,
    event: string,
    action: string,
    payloadDigest: string,
    receivedAt: Date,
  ): boolean {
    const existing = this.db
      .prepare("SELECT 1 AS present FROM github_deliveries WHERE delivery_id = ?")
      .get(deliveryId);
    if (existing !== undefined) return false;
    this.db
      .prepare(
        "INSERT INTO github_deliveries (delivery_id, event, action, payload_digest, received_at) VALUES (?, ?, ?, ?, ?)",
      )
      .run(deliveryId, event, action, payloadDigest, iso(receivedAt));
    return true;
  }

  recordCommand(input: {
    commandId: string;
    deliveryId?: string | undefined;
    repositoryId: number;
    prNumber: number;
    commentId?: number | undefined;
    actorId: number;
    actorLogin: string;
    command: string;
    headSha: string;
    receivedAt: Date;
  }): boolean {
    const existing = this.db
      .prepare("SELECT 1 AS present FROM github_commands WHERE command_id = ?")
      .get(input.commandId);
    if (existing !== undefined) return false;
    this.db
      .prepare(
        "INSERT INTO github_commands (command_id, delivery_id, repository_id, pr_number, comment_id, actor_id, actor_login, command, head_sha, received_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        input.commandId,
        input.deliveryId ?? null,
        input.repositoryId,
        input.prNumber,
        input.commentId ?? null,
        input.actorId,
        input.actorLogin,
        input.command,
        input.headSha,
        iso(input.receivedAt),
      );
    return true;
  }

  markCommandProcessed(commandId: string, now: Date = this.now()): void {
    this.db
      .prepare("UPDATE github_commands SET processed_at = ? WHERE command_id = ?")
      .run(iso(now), commandId);
  }

  listUnprocessedCommands(): Record<string, SQLOutputValue>[] {
    return this.db
      .prepare("SELECT * FROM github_commands WHERE processed_at IS NULL ORDER BY received_at")
      .all();
  }

  ensurePollActivation(repositoryId: number, now: Date): string {
    const key = `pollActivatedAt:${String(repositoryId)}`;
    const existing = this.getMeta(key);
    if (existing !== null) return existing;
    const timestamp = iso(now);
    this.setMeta(key, timestamp);
    return timestamp;
  }

  getPollActivation(repositoryId: number): string | null {
    return this.getMeta(`pollActivatedAt:${String(repositoryId)}`);
  }

  getPollCursor(repositoryId: number, source: string): string | null {
    const row = this.db
      .prepare("SELECT cursor FROM github_poll_cursors WHERE repository_id = ? AND source = ?")
      .get(repositoryId, source);
    return row === undefined ? null : rowString(row, "cursor");
  }

  setPollCursor(repositoryId: number, source: string, cursor: string, now: Date): void {
    this.db
      .prepare(
        `INSERT INTO github_poll_cursors (repository_id, source, cursor, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(repository_id, source) DO UPDATE SET
           cursor = excluded.cursor, updated_at = excluded.updated_at`,
      )
      .run(repositoryId, source, cursor, iso(now));
  }

  recordPollEvent(repositoryId: number, source: string, eventId: string, now: Date): boolean {
    const existing = this.db
      .prepare(
        "SELECT 1 AS present FROM github_poll_events WHERE repository_id = ? AND source = ? AND event_id = ?",
      )
      .get(repositoryId, source, eventId);
    if (existing !== undefined) return false;
    this.db
      .prepare(
        "INSERT INTO github_poll_events (repository_id, source, event_id, received_at) VALUES (?, ?, ?, ?)",
      )
      .run(repositoryId, source, eventId, iso(now));
    return true;
  }

  recordStopMark(repositoryId: number, prNumber: number, reason: string, now: Date): void {
    this.db
      .prepare(
        `INSERT INTO preview_stop_marks (repository_id, pr_number, stopped_at, reason)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(repository_id, pr_number) DO UPDATE SET
           stopped_at = excluded.stopped_at, reason = excluded.reason`,
      )
      .run(repositoryId, prNumber, iso(now), reason);
  }

  getStopMark(
    repositoryId: number,
    prNumber: number,
  ): { stoppedAt: string; reason: string } | null {
    const row = this.db
      .prepare(
        "SELECT stopped_at, reason FROM preview_stop_marks WHERE repository_id = ? AND pr_number = ?",
      )
      .get(repositoryId, prNumber);
    if (row === undefined) return null;
    return {
      stoppedAt: rowString(row, "stopped_at"),
      reason: rowString(row, "reason"),
    };
  }

  enqueueOutbox(
    dedupeKey: string,
    kind: OutboxEntry["kind"],
    repositoryId: number,
    prNumber: number,
    payload: Record<string, unknown>,
    now: Date = this.now(),
  ): void {
    const timestamp = iso(now);
    this.db
      .prepare(
        `INSERT INTO github_outbox (dedupe_key, kind, repository_id, pr_number, payload_json, attempts, status, last_error, created_at, updated_at, sent_at)
         VALUES (?, ?, ?, ?, ?, 0, 'pending', NULL, ?, ?, NULL)
         ON CONFLICT(dedupe_key) DO UPDATE SET
           kind = excluded.kind,
           repository_id = excluded.repository_id,
           pr_number = excluded.pr_number,
           payload_json = excluded.payload_json,
           status = 'pending',
           last_error = NULL,
           updated_at = excluded.updated_at`,
      )
      .run(dedupeKey, kind, repositoryId, prNumber, JSON.stringify(payload), timestamp, timestamp);
  }

  listPendingOutbox(limit = 50): OutboxEntry[] {
    return this.db
      .prepare(
        "SELECT * FROM github_outbox WHERE status = 'pending' ORDER BY updated_at, dedupe_key LIMIT ?",
      )
      .all(limit)
      .map(mapOutbox);
  }

  markOutboxSent(
    dedupeKey: string,
    now: Date = this.now(),
    payloadUpdate?: Record<string, unknown>,
  ): void {
    const timestamp = iso(now);
    if (payloadUpdate) {
      this.db
        .prepare(
          "UPDATE github_outbox SET status = 'sent', attempts = attempts + 1, sent_at = ?, updated_at = ?, last_error = NULL, payload_json = ? WHERE dedupe_key = ?",
        )
        .run(timestamp, timestamp, JSON.stringify(payloadUpdate), dedupeKey);
      return;
    }
    this.db
      .prepare(
        "UPDATE github_outbox SET status = 'sent', attempts = attempts + 1, sent_at = ?, updated_at = ?, last_error = NULL WHERE dedupe_key = ?",
      )
      .run(timestamp, timestamp, dedupeKey);
  }

  markOutboxFailed(dedupeKey: string, error: string, now: Date = this.now()): void {
    this.db
      .prepare(
        "UPDATE github_outbox SET status = 'failed', attempts = attempts + 1, updated_at = ?, last_error = ? WHERE dedupe_key = ?",
      )
      .run(iso(now), error.slice(0, 500), dedupeKey);
  }

  retryFailedOutbox(now: Date = this.now()): void {
    this.db
      .prepare(
        "UPDATE github_outbox SET status = 'pending', updated_at = ? WHERE status = 'failed'",
      )
      .run(iso(now));
  }

  repositoryFullName(repositoryId: number): string | null {
    const sub = this.db
      .prepare(
        "SELECT repository AS name FROM preview_subscriptions WHERE repository_id = ? LIMIT 1",
      )
      .get(repositoryId);
    if (sub !== undefined) return rowString(sub, "name");
    const session = this.db
      .prepare("SELECT repository AS name FROM preview_sessions WHERE repository_id = ? LIMIT 1")
      .get(repositoryId);
    if (session !== undefined) return rowString(session, "name");
    return null;
  }

  getSubscription(repositoryId: number, prNumber: number): PreviewSubscription | null {
    const row = this.db
      .prepare("SELECT * FROM preview_subscriptions WHERE repository_id = ? AND pr_number = ?")
      .get(repositoryId, prNumber);
    return row === undefined ? null : mapSubscription(row);
  }

  listSubscriptions(): PreviewSubscription[] {
    return this.db
      .prepare("SELECT * FROM preview_subscriptions ORDER BY repository_id, pr_number")
      .all()
      .map(mapSubscription);
  }

  private hasApprovedFork(repositoryId: number, prNumber: number, headSha: string): boolean {
    const row = this.db
      .prepare(
        "SELECT status FROM fork_approvals WHERE repository_id = ? AND pr_number = ? AND head_sha = ?",
      )
      .get(repositoryId, prNumber, headSha);
    return row !== undefined && rowString(row, "status") === "approved";
  }

  hasForkApproval(repositoryId: number, prNumber: number, headSha: string): boolean {
    return this.hasApprovedFork(repositoryId, prNumber, headSha);
  }

  private enqueueComment(repositoryId: number, prNumber: number, now: Date): void {
    this.enqueueOutbox(
      `comment:${String(repositoryId)}:${String(prNumber)}`,
      "comment_update",
      repositoryId,
      prNumber,
      {},
      now,
    );
  }

  subscribePreview(input: PreviewSubscriptionInput): {
    subscription: PreviewSubscription;
    created: boolean;
    candidateChanged: boolean;
  } {
    const repositoryId = requirePositiveInt(input.repositoryId, "repositoryId");
    const prNumber = requirePositiveInt(input.prNumber, "prNumber");
    const headSha = requireSha(input.headSha, "headSha");
    const baseSha = requireSha(input.baseSha, "baseSha");
    const repository = requireRepository(input.repository, "repository");
    const headRepository = requireRepository(input.headRepository, "headRepository");
    const headRepositoryId = requirePositiveInt(input.headRepositoryId, "headRepositoryId");
    if (input.targetBranch !== "staging") {
      fail("invalid", "Preview hanya untuk target staging");
    }
    const timestamp = iso(input.now);
    return this.transaction(() => {
      const existing = this.getSubscription(repositoryId, prNumber);
      if (existing) {
        if (existing.active && existing.headSha === headSha) {
          return {
            subscription: existing,
            created: false,
            candidateChanged: false,
          };
        }
        if (existing.active && existing.headSha !== headSha) {
          this.replaceCandidate(existing, {
            headSha,
            baseSha,
            headRepositoryId,
            headRepository,
            isFork: input.isFork,
            actorId: input.actorId,
            actorLogin: input.actorLogin,
            source: input.source,
            now: input.now,
          });
          const updated = this.getSubscription(repositoryId, prNumber);
          if (!updated) fail("not_found", "Langganan preview hilang");
          return { subscription: updated, created: false, candidateChanged: true };
        }
        const nextGeneration = existing.generation + 1;
        this.db
          .prepare(
            `UPDATE preview_subscriptions SET
              active = 1, target_branch = ?, head_sha = ?, base_sha = ?,
              head_repository_id = ?, head_repository = ?, is_fork = ?,
              request_source = ?, requested_by_actor_id = ?, requested_by_login = ?,
              requested_at = ?, candidate_state = 'waiting_ci', candidate_ready_at = NULL,
              failure_reason = NULL, run_url = NULL, generation = ?,
              active_session_id = NULL, first_ready_at = NULL, expires_at = NULL,
              max_expires_at = NULL, last_activity_at = ?, restore_eligible = 0,
              restore_expires_at = NULL, restore_max_expires_at = NULL
             WHERE repository_id = ? AND pr_number = ?`,
          )
          .run(
            input.targetBranch,
            headSha,
            baseSha,
            headRepositoryId,
            headRepository,
            input.isFork ? 1 : 0,
            input.source,
            input.actorId,
            input.actorLogin,
            timestamp,
            nextGeneration,
            timestamp,
            repositoryId,
            prNumber,
          );
        this.cancelTakeoversForPr(repositoryId, prNumber, timestamp);
        this.db
          .prepare(
            "UPDATE fork_approvals SET status = 'revoked' WHERE repository_id = ? AND pr_number = ? AND status = 'approved'",
          )
          .run(repositoryId, prNumber);
        this.enqueueOutbox(
          `label:add:${String(repositoryId)}:${String(prNumber)}`,
          "label_add",
          repositoryId,
          prNumber,
          {},
          input.now,
        );
        this.enqueueComment(repositoryId, prNumber, input.now);
        this.recordEvent(
          "preview_requested",
          { source: input.source, headSha, actorLogin: input.actorLogin },
          { repositoryId, prNumber, now: input.now },
        );
        const updated = this.getSubscription(repositoryId, prNumber);
        if (!updated) fail("not_found", "Langganan preview hilang");
        return { subscription: updated, created: true, candidateChanged: true };
      }
      const generation = 1;
      this.db
        .prepare(
          `INSERT INTO preview_subscriptions (
            repository_id, repository, pr_number, active, target_branch, head_sha, base_sha,
            head_repository_id, head_repository, is_fork, request_source,
            requested_by_actor_id, requested_by_login, requested_at,
            candidate_state, candidate_ready_at, failure_reason, run_url,
            generation, active_session_id, first_ready_at, expires_at, max_expires_at,
            last_activity_at, restore_eligible, restore_expires_at, restore_max_expires_at, comment_id
          ) VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'waiting_ci', NULL, NULL, NULL, ?, NULL, NULL, NULL, NULL, ?, 0, NULL, NULL, NULL)`,
        )
        .run(
          repositoryId,
          repository,
          prNumber,
          input.targetBranch,
          headSha,
          baseSha,
          headRepositoryId,
          headRepository,
          input.isFork ? 1 : 0,
          input.source,
          input.actorId,
          input.actorLogin,
          timestamp,
          generation,
          timestamp,
        );
      this.enqueueOutbox(
        `label:add:${String(repositoryId)}:${String(prNumber)}`,
        "label_add",
        repositoryId,
        prNumber,
        {},
        input.now,
      );
      this.enqueueComment(repositoryId, prNumber, input.now);
      this.recordEvent(
        "preview_requested",
        { source: input.source, headSha, actorLogin: input.actorLogin },
        { repositoryId, prNumber, now: input.now },
      );
      const created = this.getSubscription(repositoryId, prNumber);
      if (!created) fail("not_found", "Langganan preview hilang");
      return { subscription: created, created: true, candidateChanged: true };
    });
  }

  private replaceCandidate(
    existing: PreviewSubscription,
    input: {
      headSha: string;
      baseSha: string;
      headRepositoryId: number;
      headRepository: string;
      isFork: boolean;
      actorId: number;
      actorLogin: string;
      source: "label" | "command";
      now: Date;
    },
  ): void {
    const timestamp = iso(input.now);
    this.db
      .prepare(
        `UPDATE preview_subscriptions SET
          head_sha = ?, base_sha = ?, head_repository_id = ?, head_repository = ?,
          is_fork = ?, candidate_state = 'waiting_ci', candidate_ready_at = NULL,
          failure_reason = NULL, run_url = NULL, restore_eligible = 0,
          restore_expires_at = NULL, restore_max_expires_at = NULL,
          last_activity_at = ?
         WHERE repository_id = ? AND pr_number = ?`,
      )
      .run(
        input.headSha,
        input.baseSha,
        input.headRepositoryId,
        input.headRepository,
        input.isFork ? 1 : 0,
        timestamp,
        existing.repositoryId,
        existing.prNumber,
      );
    this.db
      .prepare(
        "UPDATE fork_approvals SET status = 'revoked' WHERE repository_id = ? AND pr_number = ? AND head_sha <> ? AND status = 'approved'",
      )
      .run(existing.repositoryId, existing.prNumber, input.headSha);
    this.cancelTakeoversForPr(existing.repositoryId, existing.prNumber, timestamp);
    this.enqueueComment(existing.repositoryId, existing.prNumber, input.now);
    this.recordEvent(
      "preview_candidate_replaced",
      { headSha: input.headSha, actorLogin: input.actorLogin, source: input.source },
      {
        repositoryId: existing.repositoryId,
        prNumber: existing.prNumber,
        now: input.now,
      },
    );
  }

  recordPush(input: {
    repositoryId: number;
    prNumber: number;
    headSha: string;
    baseSha: string;
    headRepositoryId: number;
    headRepository: string;
    isFork: boolean;
    targetBranch: string;
    actorId: number;
    actorLogin: string;
    now: Date;
  }): PreviewSubscription | null {
    const repositoryId = requirePositiveInt(input.repositoryId, "repositoryId");
    const prNumber = requirePositiveInt(input.prNumber, "prNumber");
    const headSha = requireSha(input.headSha, "headSha");
    const baseSha = requireSha(input.baseSha, "baseSha");
    return this.transaction(() => {
      const existing = this.getSubscription(repositoryId, prNumber);
      if (!existing || !existing.active) return null;
      if (input.targetBranch !== "staging") {
        this.stopPreviewInternal(repositoryId, prNumber, "target_changed", input.now);
        return this.getSubscription(repositoryId, prNumber);
      }
      if (existing.headSha === headSha && existing.baseSha === baseSha) return existing;
      this.replaceCandidate(existing, {
        headSha,
        baseSha,
        headRepositoryId: requirePositiveInt(input.headRepositoryId, "headRepositoryId"),
        headRepository: requireRepository(input.headRepository, "headRepository"),
        isFork: input.isFork,
        actorId: input.actorId,
        actorLogin: input.actorLogin,
        source: "command",
        now: input.now,
      });
      return this.getSubscription(repositoryId, prNumber);
    });
  }

  recordValidationCheck(input: {
    repositoryId: number;
    prNumber: number;
    headSha: string;
    checkName: string;
    passed: boolean;
    failureReason?: string | undefined;
    runUrl?: string | undefined;
    requiredChecks: readonly string[];
    now: Date;
  }): PreviewSubscription | null {
    const repositoryId = requirePositiveInt(input.repositoryId, "repositoryId");
    const prNumber = requirePositiveInt(input.prNumber, "prNumber");
    const headSha = requireSha(input.headSha, "headSha");
    const checkName = input.checkName;
    if (!input.requiredChecks.includes(checkName)) {
      fail("invalid", "Nama pemeriksaan validasi tidak dikenal");
    }
    return this.transaction(() => {
      const subscription = this.getSubscription(repositoryId, prNumber);
      if (!subscription || !subscription.active || subscription.headSha !== headSha) return null;
      const baseSha = subscription.baseSha;
      const timestamp = iso(input.now);
      this.db
        .prepare(
          `INSERT INTO validation_checks (repository_id, pr_number, head_sha, base_sha, check_name, passed, failure_reason, run_url, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(repository_id, pr_number, head_sha, check_name) DO UPDATE SET
             base_sha = excluded.base_sha,
             passed = excluded.passed,
             failure_reason = excluded.failure_reason,
             run_url = excluded.run_url,
             updated_at = excluded.updated_at`,
        )
        .run(
          repositoryId,
          prNumber,
          headSha,
          baseSha,
          checkName,
          input.passed ? 1 : 0,
          input.failureReason ?? null,
          input.runUrl ?? null,
          timestamp,
        );
      const checks = this.db
        .prepare(
          "SELECT check_name, passed, failure_reason, run_url FROM validation_checks WHERE repository_id = ? AND pr_number = ? AND head_sha = ? AND base_sha = ?",
        )
        .all(repositoryId, prNumber, headSha, baseSha);
      const byName = new Map<
        string,
        { passed: boolean; failureReason: string | null; runUrl: string | null }
      >();
      for (const row of checks) {
        byName.set(rowString(row, "check_name"), {
          passed: rowNumber(row, "passed") !== 0,
          failureReason: rowNullableString(row, "failure_reason"),
          runUrl: rowNullableString(row, "run_url"),
        });
      }
      const failed = input.requiredChecks
        .map((name) => ({ name, check: byName.get(name) }))
        .find((entry) => entry.check !== undefined && !entry.check.passed);
      if (failed && failed.check) {
        return this.recordValidation({
          repositoryId,
          prNumber,
          headSha,
          passed: false,
          failureReason: failed.check.failureReason ?? `Pemeriksaan ${failed.name} gagal`,
          runUrl: failed.check.runUrl ?? input.runUrl,
          now: input.now,
        });
      }
      const allPassed = input.requiredChecks.every((name) => byName.get(name)?.passed === true);
      if (!allPassed) {
        this.enqueueComment(repositoryId, prNumber, input.now);
        return this.getSubscription(repositoryId, prNumber);
      }
      let failureReason: string | undefined;
      let runUrl: string | undefined;
      for (const name of input.requiredChecks) {
        const check = byName.get(name);
        if (check?.runUrl) {
          runUrl = check.runUrl;
          break;
        }
      }
      return this.recordValidation({
        repositoryId,
        prNumber,
        headSha,
        passed: true,
        failureReason,
        runUrl,
        now: input.now,
      });
    });
  }

  recordValidation(input: {
    repositoryId: number;
    prNumber: number;
    headSha: string;
    passed: boolean;
    failureReason?: string | undefined;
    runUrl?: string | undefined;
    now: Date;
  }): PreviewSubscription | null {
    const repositoryId = requirePositiveInt(input.repositoryId, "repositoryId");
    const prNumber = requirePositiveInt(input.prNumber, "prNumber");
    const headSha = requireSha(input.headSha, "headSha");
    return this.transaction(() => {
      const existing = this.getSubscription(repositoryId, prNumber);
      if (!existing || !existing.active || existing.headSha !== headSha) return null;
      if (input.passed) {
        if (existing.candidateState === "ci_passed" && existing.candidateReadyAt !== null) {
          return existing;
        }
        const timestamp = iso(input.now);
        this.db
          .prepare(
            `UPDATE preview_subscriptions SET candidate_state = 'ci_passed',
              candidate_ready_at = COALESCE(candidate_ready_at, ?),
              failure_reason = NULL, run_url = ?
             WHERE repository_id = ? AND pr_number = ?`,
          )
          .run(timestamp, input.runUrl ?? null, repositoryId, prNumber);
      } else {
        this.db
          .prepare(
            `UPDATE preview_subscriptions SET candidate_state = 'ci_failed',
              candidate_ready_at = NULL, failure_reason = ?, run_url = ?,
              restore_eligible = 0, restore_expires_at = NULL, restore_max_expires_at = NULL
             WHERE repository_id = ? AND pr_number = ?`,
          )
          .run(
            input.failureReason ?? "Validasi CI gagal",
            input.runUrl ?? null,
            repositoryId,
            prNumber,
          );
      }
      this.enqueueComment(repositoryId, prNumber, input.now);
      this.recordEvent(
        "preview_validation",
        { headSha, passed: input.passed, runUrl: input.runUrl ?? null },
        { repositoryId, prNumber, now: input.now },
      );
      return this.getSubscription(repositoryId, prNumber);
    });
  }

  approveFork(input: {
    repositoryId: number;
    prNumber: number;
    headSha: string;
    approverId: number;
    approverLogin: string;
    isMaintainer: boolean;
    now: Date;
  }): PreviewSubscription {
    if (!input.isMaintainer) fail("forbidden", "Persetujuan fork wajib maintainer atau admin");
    const repositoryId = requirePositiveInt(input.repositoryId, "repositoryId");
    const prNumber = requirePositiveInt(input.prNumber, "prNumber");
    const headSha = requireSha(input.headSha, "headSha");
    return this.transaction(() => {
      const subscription = this.getSubscription(repositoryId, prNumber);
      if (!subscription || !subscription.active) {
        fail("not_active", "Permintaan preview tidak aktif");
      }
      if (!subscription.isFork) fail("invalid", "PR ini bukan dari fork");
      if (subscription.headSha !== headSha) fail("stale_generation", "SHA kandidat sudah berubah");
      this.db
        .prepare(
          `INSERT INTO fork_approvals (repository_id, pr_number, head_sha, approver_id, approver_login, approved_at, status)
           VALUES (?, ?, ?, ?, ?, ?, 'approved')
           ON CONFLICT(repository_id, pr_number, head_sha) DO UPDATE SET
             approver_id = excluded.approver_id,
             approver_login = excluded.approver_login,
             approved_at = excluded.approved_at,
             status = 'approved'`,
        )
        .run(
          repositoryId,
          prNumber,
          headSha,
          requirePositiveInt(input.approverId, "approverId"),
          input.approverLogin,
          iso(input.now),
        );
      this.enqueueComment(repositoryId, prNumber, input.now);
      this.recordEvent(
        "fork_approved",
        { headSha, approverLogin: input.approverLogin },
        { repositoryId, prNumber, now: input.now },
      );
      return subscription;
    });
  }

  getForkApproval(repositoryId: number, prNumber: number, headSha: string): ForkApproval | null {
    const row = this.db
      .prepare(
        "SELECT * FROM fork_approvals WHERE repository_id = ? AND pr_number = ? AND head_sha = ?",
      )
      .get(repositoryId, prNumber, headSha);
    if (row === undefined) return null;
    const status = rowString(row, "status");
    if (status !== "approved" && status !== "revoked") fail("invalid", "status fork tidak valid");
    return {
      repositoryId: rowNumber(row, "repository_id"),
      prNumber: rowNumber(row, "pr_number"),
      headSha: rowString(row, "head_sha"),
      approverId: rowNumber(row, "approver_id"),
      approverLogin: rowString(row, "approver_login"),
      approvedAt: rowString(row, "approved_at"),
      status,
    };
  }

  recordUserActivity(input: {
    repositoryId: number;
    prNumber: number;
    actorId: number;
    now: Date;
  }): PreviewSubscription | null {
    return this.transaction(() => {
      const existing = this.getSubscription(input.repositoryId, input.prNumber);
      if (!existing || !existing.active) return null;
      const timestamp = iso(input.now);
      this.db
        .prepare(
          "UPDATE preview_subscriptions SET last_activity_at = ? WHERE repository_id = ? AND pr_number = ?",
        )
        .run(timestamp, input.repositoryId, input.prNumber);
      this.db
        .prepare(
          "UPDATE preview_sessions SET last_activity_at = ?, updated_at = ? WHERE subscription_key = ? AND status = 'ready'",
        )
        .run(timestamp, timestamp, subscriptionKey(input.repositoryId, input.prNumber));
      return this.getSubscription(input.repositoryId, input.prNumber);
    });
  }

  recordStreamActivity(input: {
    sessionId: number;
    generation: number;
    streamId: string;
    now: Date;
  }): boolean {
    const session = this.getSession(input.sessionId);
    if (
      !session ||
      session.generation !== input.generation ||
      !ACTIVE_SESSION_STATUSES.includes(session.status)
    ) {
      return false;
    }
    this.db
      .prepare(
        `INSERT INTO activity_streams (session_id, generation, stream_id, last_seen_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(session_id, generation, stream_id) DO UPDATE SET last_seen_at = excluded.last_seen_at`,
      )
      .run(input.sessionId, input.generation, input.streamId.slice(0, 200), iso(input.now));
    if (session.subscriptionKey !== null) {
      this.db
        .prepare(
          "UPDATE preview_subscriptions SET last_activity_at = ? WHERE (repository_id || ':' || pr_number) = ?",
        )
        .run(iso(input.now), session.subscriptionKey);
    }
    return true;
  }

  maxStreamSeenAt(sessionId: number, generation: number): string | null {
    const row = this.db
      .prepare(
        "SELECT MAX(last_seen_at) AS latest FROM activity_streams WHERE session_id = ? AND generation = ?",
      )
      .get(sessionId, generation);
    return row === undefined ? null : rowNullableString(row, "latest");
  }

  extendPreview(input: {
    repositoryId: number;
    prNumber: number;
    actorId: number;
    actorLogin: string;
    extendMs: number;
    now: Date;
  }): { expiresAt: string; extended: boolean } {
    return this.transaction(() => {
      const subscription = this.getSubscription(input.repositoryId, input.prNumber);
      if (!subscription || !subscription.active || subscription.activeSessionId === null) {
        fail("not_active", "Tidak ada sesi preview aktif untuk diperpanjang");
      }
      const session = this.getSession(subscription.activeSessionId);
      if (!session || session.status !== "ready") {
        fail("not_active", "Tidak ada sesi preview aktif untuk diperpanjang");
      }
      const currentExpiry = Date.parse(session.expiresAt ?? subscription.expiresAt ?? "");
      const maxExpiry = Date.parse(session.maxExpiresAt ?? subscription.maxExpiresAt ?? "");
      if (!Number.isFinite(currentExpiry) || !Number.isFinite(maxExpiry)) {
        fail("invalid", "Batas sesi preview tidak valid");
      }
      const nextExpiry = Math.min(currentExpiry + input.extendMs, maxExpiry);
      const timestamp = iso(input.now);
      const expiresAt = new Date(nextExpiry).toISOString();
      this.db
        .prepare(
          "UPDATE preview_sessions SET expires_at = ?, updated_at = ?, last_activity_at = ? WHERE id = ? AND generation = ?",
        )
        .run(expiresAt, timestamp, timestamp, session.id, session.generation);
      this.db
        .prepare(
          "UPDATE preview_subscriptions SET expires_at = ?, last_activity_at = ? WHERE repository_id = ? AND pr_number = ?",
        )
        .run(expiresAt, timestamp, input.repositoryId, input.prNumber);
      this.enqueueComment(input.repositoryId, input.prNumber, input.now);
      this.recordEvent(
        "preview_extended",
        { previousExpiresAt: session.expiresAt, expiresAt, actorLogin: input.actorLogin },
        {
          sessionId: session.id,
          generation: session.generation,
          repositoryId: input.repositoryId,
          prNumber: input.prNumber,
          now: input.now,
        },
      );
      return { expiresAt, extended: nextExpiry > currentExpiry };
    });
  }

  stopPreview(input: {
    repositoryId: number;
    prNumber: number;
    reason: StopReason;
    actorId?: number | undefined;
    actorLogin?: string | undefined;
    now: Date;
  }): PreviewSubscription | null {
    return this.transaction(() =>
      this.stopPreviewInternal(input.repositoryId, input.prNumber, input.reason, input.now, input),
    );
  }

  private stopPreviewInternal(
    repositoryId: number,
    prNumber: number,
    reason: StopReason,
    now: Date,
    detail?: { actorId?: number | undefined; actorLogin?: string | undefined },
  ): PreviewSubscription | null {
    const existing = this.getSubscription(repositoryId, prNumber);
    if (!existing) return null;
    const timestamp = iso(now);
    this.recordStopMark(repositoryId, prNumber, reason, now);
    this.db
      .prepare(
        `UPDATE preview_subscriptions SET
          active = 0, restore_eligible = 0, restore_expires_at = NULL, restore_max_expires_at = NULL
         WHERE repository_id = ? AND pr_number = ?`,
      )
      .run(repositoryId, prNumber);
    this.cancelTakeoversForPr(repositoryId, prNumber, timestamp);
    this.db
      .prepare(
        `UPDATE fork_approvals SET status = 'revoked'
         WHERE repository_id = ? AND pr_number = ? AND status = 'approved'`,
      )
      .run(repositoryId, prNumber);
    const session =
      existing.activeSessionId === null ? null : this.getSession(existing.activeSessionId);
    if (session && ACTIVE_SESSION_STATUSES.includes(session.status)) {
      if (session.stopReason === null) {
        this.db
          .prepare(
            "UPDATE preview_sessions SET stop_reason = ?, stop_requested_at = ?, updated_at = ? WHERE id = ? AND generation = ?",
          )
          .run(reason, timestamp, timestamp, session.id, session.generation);
      }
      this.revokeRoutes(session.id, now, true);
      if (session.deploymentId !== null) {
        this.enqueueOutbox(
          `deployment:inactive:${String(session.id)}:${String(session.generation)}`,
          "deployment_status",
          repositoryId,
          prNumber,
          {
            action: "status",
            sessionId: session.id,
            generation: session.generation,
            deploymentId: session.deploymentId,
            state: "inactive",
            environment: session.environment,
          },
          now,
        );
      }
    }
    this.enqueueOutbox(
      `label:remove:${String(repositoryId)}:${String(prNumber)}`,
      "label_remove",
      repositoryId,
      prNumber,
      {},
      now,
    );
    this.db
      .prepare("DELETE FROM github_outbox WHERE dedupe_key = ?")
      .run(`label:add:${String(repositoryId)}:${String(prNumber)}`);
    this.enqueueComment(repositoryId, prNumber, now);
    this.recordEvent(
      "preview_stopped",
      { reason, actorId: detail?.actorId ?? null, actorLogin: detail?.actorLogin ?? null },
      {
        repositoryId,
        prNumber,
        sessionId: session?.id ?? null,
        generation: session?.generation ?? null,
        now,
      },
    );
    return this.getSubscription(repositoryId, prNumber);
  }

  requestTakeover(input: {
    repositoryId: number;
    prNumber: number;
    actorId: number;
    actorLogin: string;
    isMaintainer: boolean;
    now: Date;
  }): { takeover: TakeoverRequest; created: boolean } {
    if (!input.isMaintainer) fail("forbidden", "Takeover wajib maintainer atau admin");
    return this.transaction(() => {
      const subscription = this.getSubscription(input.repositoryId, input.prNumber);
      if (!subscription || !subscription.active) {
        fail("not_active", "Permintaan preview tidak aktif");
      }
      const active = this.getActiveSession();
      if (!active) fail("conflict", "Tidak ada sesi aktif untuk diambil alih");
      if (
        active.kind === "preview" &&
        active.repositoryId === input.repositoryId &&
        active.prNumber === input.prNumber
      ) {
        fail("conflict", "Preview PR ini sudah aktif");
      }
      const existing = this.db
        .prepare(
          "SELECT * FROM takeover_requests WHERE repository_id = ? AND pr_number = ? AND status = 'pending'",
        )
        .get(input.repositoryId, input.prNumber);
      if (existing !== undefined) {
        const request = mapTakeover(existing);
        if (
          request.targetSha === subscription.headSha &&
          request.replacedSessionId === active.id &&
          request.replacedSessionGeneration === active.generation
        ) {
          return { takeover: request, created: false };
        }
        this.db
          .prepare(
            "UPDATE takeover_requests SET status = 'cancelled', resolved_at = ? WHERE id = ?",
          )
          .run(iso(input.now), request.id);
      }
      const result = this.db
        .prepare(
          `INSERT INTO takeover_requests (
            repository_id, pr_number, target_sha, actor_id, actor_login,
            replaced_session_id, replaced_session_generation, status, requested_at, resolved_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, NULL)`,
        )
        .run(
          input.repositoryId,
          input.prNumber,
          subscription.headSha,
          input.actorId,
          input.actorLogin,
          active.id,
          active.generation,
          iso(input.now),
        );
      const id = Number(result.lastInsertRowid);
      const row = this.db.prepare("SELECT * FROM takeover_requests WHERE id = ?").get(id);
      if (row === undefined) fail("not_found", "Takeover tidak tersimpan");
      this.enqueueComment(input.repositoryId, input.prNumber, input.now);
      this.recordEvent(
        "takeover_requested",
        {
          targetSha: subscription.headSha,
          replacedSessionId: active.id,
          replacedSessionGeneration: active.generation,
          actorLogin: input.actorLogin,
        },
        {
          repositoryId: input.repositoryId,
          prNumber: input.prNumber,
          sessionId: active.id,
          generation: active.generation,
          now: input.now,
        },
      );
      return { takeover: mapTakeover(row), created: true };
    });
  }

  private cancelTakeoversForPr(repositoryId: number, prNumber: number, nowIso: string): void {
    this.db
      .prepare(
        "UPDATE takeover_requests SET status = 'cancelled', resolved_at = ? WHERE repository_id = ? AND pr_number = ? AND status = 'pending'",
      )
      .run(nowIso, repositoryId, prNumber);
  }

  pendingTakeovers(): TakeoverRequest[] {
    return this.db
      .prepare("SELECT * FROM takeover_requests WHERE status = 'pending' ORDER BY requested_at, id")
      .all()
      .map(mapTakeover);
  }

  resolveTakeover(id: number, status: "consumed" | "cancelled", now: Date): void {
    this.db
      .prepare(
        "UPDATE takeover_requests SET status = ?, resolved_at = ? WHERE id = ? AND status = 'pending'",
      )
      .run(status, iso(now), id);
  }

  cancelTakeoverForSubscription(repositoryId: number, prNumber: number, now: Date): void {
    this.cancelTakeoversForPr(repositoryId, prNumber, iso(now));
  }

  notifyComment(repositoryId: number, prNumber: number, now: Date = this.now()): void {
    this.enqueueComment(repositoryId, prNumber, now);
  }

  setSessionDeploymentId(sessionId: number, deploymentId: number): void {
    this.db
      .prepare("UPDATE preview_sessions SET deployment_id = ?, updated_at = ? WHERE id = ?")
      .run(deploymentId, iso(this.now()), sessionId);
  }

  cancelStaleNightlyReservations(now: Date, maxAgeMs: number): number {
    const threshold = now.getTime() - maxAgeMs;
    const rows = this.db
      .prepare("SELECT id, created_at FROM nightly_reservations WHERE status = 'waiting'")
      .all();
    let cancelled = 0;
    for (const row of rows) {
      const id = rowNumber(row, "id");
      const createdAt = Date.parse(rowString(row, "created_at"));
      if (Number.isFinite(createdAt) && createdAt <= threshold) {
        this.db
          .prepare("UPDATE nightly_reservations SET status = 'cancelled' WHERE id = ?")
          .run(id);
        cancelled += 1;
      }
    }
    return cancelled;
  }

  enqueueDeploymentEvent(input: {
    dedupeKey: string;
    repositoryId: number;
    prNumber: number;
    payload: Record<string, unknown>;
    now: Date;
  }): void {
    this.enqueueOutbox(
      input.dedupeKey,
      "deployment_status",
      input.repositoryId,
      input.prNumber,
      input.payload,
      input.now,
    );
  }

  rebuildPreview(input: {
    repositoryId: number;
    prNumber: number;
    actorId: number;
    actorLogin: string;
    now: Date;
  }): { queued: boolean; restartActive: boolean } {
    return this.transaction(() => {
      const subscription = this.getSubscription(input.repositoryId, input.prNumber);
      if (!subscription || !subscription.active) {
        fail("not_active", "Permintaan preview tidak aktif");
      }
      if (subscription.candidateState !== "ci_passed") {
        fail("not_active", "SHA terkini belum lolos validasi CI");
      }
      if (
        subscription.isFork &&
        !this.hasApprovedFork(input.repositoryId, input.prNumber, subscription.headSha)
      ) {
        fail("forbidden", "Fork memerlukan persetujuan maintainer untuk SHA ini");
      }
      const active = this.getActiveSession();
      const ownActive =
        active !== null &&
        active.kind === "preview" &&
        active.repositoryId === input.repositoryId &&
        active.prNumber === input.prNumber;
      if (ownActive) {
        if (active.stopReason === null) {
          this.db
            .prepare(
              "UPDATE preview_sessions SET stop_reason = 'rebuild', stop_requested_at = ?, updated_at = ? WHERE id = ? AND generation = ?",
            )
            .run(iso(input.now), iso(input.now), active.id, active.generation);
        }
        this.revokeRoutes(active.id, input.now, true);
      }
      this.enqueueComment(input.repositoryId, input.prNumber, input.now);
      this.recordEvent(
        "preview_rebuild_requested",
        { restartActive: ownActive, actorLogin: input.actorLogin },
        {
          repositoryId: input.repositoryId,
          prNumber: input.prNumber,
          sessionId: ownActive ? active.id : null,
          generation: ownActive ? active.generation : null,
          now: input.now,
        },
      );
      return { queued: !ownActive, restartActive: ownActive };
    });
  }

  registerNightlyReservation(input: {
    repositoryId: number;
    repository: string;
    runId: number;
    runAttempt: number;
    candidateSha: string;
    expectedMainSha: string;
    now: Date;
  }): { reservation: NightlyReservation; created: boolean } {
    const repositoryId = requirePositiveInt(input.repositoryId, "repositoryId");
    const runId = requirePositiveInt(input.runId, "runId");
    const runAttempt = requirePositiveInt(input.runAttempt, "runAttempt");
    const candidateSha = requireSha(input.candidateSha, "candidateSha");
    const expectedMainSha = requireSha(input.expectedMainSha, "expectedMainSha");
    const repository = requireRepository(input.repository, "repository");
    return this.transaction(() => {
      const existing = this.db
        .prepare(
          "SELECT * FROM nightly_reservations WHERE repository_id = ? AND run_id = ? AND run_attempt = ?",
        )
        .get(repositoryId, runId, runAttempt);
      if (existing !== undefined) {
        const reservation = mapReservation(existing);
        if (
          reservation.candidateSha !== candidateSha ||
          reservation.expectedMainSha !== expectedMainSha ||
          reservation.repository !== repository
        ) {
          fail("conflict", "Identitas reservasi nightly tidak cocok");
        }
        return { reservation, created: false };
      }
      const result = this.db
        .prepare(
          `INSERT INTO nightly_reservations (
            repository_id, repository, run_id, run_attempt, candidate_sha, expected_main_sha,
            status, created_at, granted_at, session_id, expires_at
          ) VALUES (?, ?, ?, ?, ?, ?, 'waiting', ?, NULL, NULL, NULL)`,
        )
        .run(
          repositoryId,
          repository,
          runId,
          runAttempt,
          candidateSha,
          expectedMainSha,
          iso(input.now),
        );
      const id = Number(result.lastInsertRowid);
      const row = this.db.prepare("SELECT * FROM nightly_reservations WHERE id = ?").get(id);
      if (row === undefined) fail("not_found", "Reservasi nightly tidak tersimpan");
      this.recordEvent(
        "nightly_reservation_requested",
        { runId, runAttempt, candidateSha },
        { repositoryId, now: input.now },
      );
      return { reservation: mapReservation(row), created: true };
    });
  }

  cancelNightlyReservation(input: {
    repositoryId: number;
    runId: number;
    runAttempt: number;
    now: Date;
  }): NightlyReservation | null {
    return this.transaction(() => {
      const row = this.db
        .prepare(
          "SELECT * FROM nightly_reservations WHERE repository_id = ? AND run_id = ? AND run_attempt = ?",
        )
        .get(input.repositoryId, input.runId, input.runAttempt);
      if (row === undefined) return null;
      const reservation = mapReservation(row);
      if (reservation.status === "waiting" || reservation.status === "granted") {
        this.db
          .prepare("UPDATE nightly_reservations SET status = 'cancelled' WHERE id = ?")
          .run(reservation.id);
        if (reservation.status === "granted" && reservation.sessionId !== null) {
          const session = this.getSession(reservation.sessionId);
          if (session && session.status === "reserved") {
            this.db
              .prepare(
                "UPDATE preview_sessions SET status = 'cleaned', cleaned_at = ?, updated_at = ?, last_error = ? WHERE id = ? AND generation = ?",
              )
              .run(
                iso(input.now),
                iso(input.now),
                "Reservasi nightly dibatalkan",
                session.id,
                session.generation,
              );
          }
        }
      }
      const updated = this.db
        .prepare("SELECT * FROM nightly_reservations WHERE id = ?")
        .get(reservation.id);
      return updated === undefined ? null : mapReservation(updated);
    });
  }

  getNightlyReservation(
    repositoryId: number,
    runId: number,
    runAttempt: number,
  ): NightlyReservation | null {
    const row = this.db
      .prepare(
        "SELECT * FROM nightly_reservations WHERE repository_id = ? AND run_id = ? AND run_attempt = ?",
      )
      .get(repositoryId, runId, runAttempt);
    return row === undefined ? null : mapReservation(row);
  }

  waitingNightlyReservations(): NightlyReservation[] {
    return this.db
      .prepare(
        "SELECT * FROM nightly_reservations WHERE status = 'waiting' ORDER BY created_at, id",
      )
      .all()
      .map(mapReservation);
  }

  markNightlyReservationStatus(
    id: number,
    status: NightlyReservation["status"],
    fields: {
      grantedAt?: Date | undefined;
      sessionId?: number | undefined;
      expiresAt?: Date | undefined;
    } = {},
  ): NightlyReservation {
    const current = this.db.prepare("SELECT * FROM nightly_reservations WHERE id = ?").get(id);
    if (current === undefined) fail("not_found", "Reservasi nightly tidak ditemukan");
    const reservation = mapReservation(current);
    this.db
      .prepare(
        `UPDATE nightly_reservations SET status = ?, granted_at = ?, session_id = ?, expires_at = ? WHERE id = ?`,
      )
      .run(
        status,
        fields.grantedAt ? iso(fields.grantedAt) : reservation.grantedAt,
        fields.sessionId ?? reservation.sessionId,
        fields.expiresAt ? iso(fields.expiresAt) : reservation.expiresAt,
        id,
      );
    const updated = this.db.prepare("SELECT * FROM nightly_reservations WHERE id = ?").get(id);
    if (updated === undefined) fail("not_found", "Reservasi nightly hilang");
    return mapReservation(updated);
  }

  getSession(id: number): PreviewSession | null {
    const row = this.db.prepare("SELECT * FROM preview_sessions WHERE id = ?").get(id);
    return row === undefined ? null : mapSession(row);
  }

  getActiveSession(): PreviewSession | null {
    const row = this.db
      .prepare(
        "SELECT * FROM preview_sessions WHERE status IN ('reserved', 'provisioning', 'ready', 'stopping', 'cleaning') ORDER BY id DESC LIMIT 1",
      )
      .get();
    return row === undefined ? null : mapSession(row);
  }

  getActiveNightlyOwner(): { reservation: NightlyReservation; session: PreviewSession } | null {
    const rows = this.db
      .prepare(
        "SELECT * FROM nightly_reservations WHERE status IN ('granted', 'active') ORDER BY id DESC",
      )
      .all()
      .map(mapReservation);
    for (const reservation of rows) {
      if (reservation.sessionId === null) continue;
      const session = this.getSession(reservation.sessionId);
      if (!session || session.kind !== "nightly") continue;
      return { reservation, session };
    }
    return null;
  }

  getLatestSessionForPr(repositoryId: number, prNumber: number): PreviewSession | null {
    const row = this.db
      .prepare(
        "SELECT * FROM preview_sessions WHERE repository_id = ? AND pr_number = ? ORDER BY id DESC LIMIT 1",
      )
      .get(repositoryId, prNumber);
    return row === undefined ? null : mapSession(row);
  }

  listSessions(): PreviewSession[] {
    return this.db.prepare("SELECT * FROM preview_sessions ORDER BY id").all().map(mapSession);
  }

  reserveSession(input: {
    kind: PreviewSessionKind;
    repositoryId: number;
    repository: string;
    prNumber?: number | undefined;
    candidateSha: string;
    baseSha?: string | undefined;
    actorId?: number | undefined;
    actorLogin?: string | undefined;
    reservationId?: number | undefined;
    runId?: number | undefined;
    runAttempt?: number | undefined;
    workflowRef?: string | undefined;
    environment?: string | undefined;
    platformHostname?: string | undefined;
    ppidHostname?: string | undefined;
    owner: string;
    hostLockOwner: string;
    hostLockRunKey: string;
    now: Date;
  }): PreviewSession {
    return this.transaction(() => {
      if (this.isSlotBlocked()) {
        fail("slot_blocked", `Slot host diblokir: ${this.slotBlockReason() ?? "tidak diketahui"}`);
      }
      const active = this.getActiveSession();
      if (active) fail("conflict", `Slot host sedang dipakai sesi ${String(active.id)}`);
      const nightly = this.getActiveNightlyOwner();
      if (nightly) {
        fail(
          "conflict",
          `Slot host masih dimiliki nightly ${String(nightly.reservation.runId)}-${String(nightly.reservation.runAttempt)}`,
        );
      }
      const generation = this.nextGeneration();
      const hostLockOwner =
        input.kind === "preview"
          ? `${input.hostLockOwner}:${String(generation)}`
          : input.hostLockOwner;
      const timestamp = iso(input.now);
      const subKey =
        input.kind === "preview" && input.prNumber !== undefined
          ? subscriptionKey(input.repositoryId, input.prNumber)
          : null;
      const result = this.db
        .prepare(
          `INSERT INTO preview_sessions (
            kind, generation, status, repository_id, repository, pr_number, subscription_key,
            candidate_sha, base_sha, environment, platform_hostname, ppid_hostname, deployment_id,
            owner, host_lock_run_key, host_lock_owner, reservation_id, run_id, run_attempt,
            workflow_ref, actor_id, actor_login, stop_reason, stop_requested_at,
            failure_reason, run_url, created_at, updated_at, ready_at, expires_at, max_expires_at,
            last_activity_at, cleanup_started_at, cleaned_at, cleanup_attempts, last_error
          ) VALUES (?, ?, 'reserved', ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, ?, ?, NULL, NULL, NULL, ?, NULL, NULL, 0, NULL)`,
        )
        .run(
          input.kind,
          generation,
          input.repositoryId,
          input.repository,
          input.prNumber ?? null,
          subKey,
          requireSha(input.candidateSha, "candidateSha"),
          input.baseSha ?? null,
          input.environment ?? null,
          input.platformHostname ?? null,
          input.ppidHostname ?? null,
          input.owner,
          input.hostLockRunKey,
          hostLockOwner,
          input.reservationId ?? null,
          input.runId ?? null,
          input.runAttempt ?? null,
          input.workflowRef ?? null,
          input.actorId ?? null,
          input.actorLogin ?? null,
          timestamp,
          timestamp,
          input.now.toISOString(),
        );
      const id = Number(result.lastInsertRowid);
      if (subKey !== null) {
        this.db
          .prepare(
            "UPDATE preview_subscriptions SET active_session_id = ?, request_source = CASE WHEN request_source = 'restore' THEN request_source ELSE request_source END WHERE (repository_id || ':' || pr_number) = ?",
          )
          .run(id, subKey);
      }
      const session = this.getSession(id);
      if (!session) fail("not_found", "Sesi preview tidak tersimpan");
      this.recordEvent(
        "session_reserved",
        { kind: input.kind, owner: input.owner, candidateSha: input.candidateSha },
        {
          sessionId: session.id,
          generation: session.generation,
          repositoryId: input.repositoryId,
          prNumber: input.prNumber ?? null,
          now: input.now,
        },
      );
      return session;
    });
  }

  transitionSession(input: {
    sessionId: number;
    generation: number;
    from: readonly PreviewSessionStatus[];
    to: PreviewSessionStatus;
    fields?: Partial<{
      status: PreviewSessionStatus;
      stopReason: StopReason | null;
      stopRequestedAt: string | null;
      failureReason: string | null;
      runUrl: string | null;
      readyAt: string | null;
      expiresAt: string | null;
      maxExpiresAt: string | null;
      lastActivityAt: string | null;
      cleanupStartedAt: string | null;
      cleanedAt: string | null;
      cleanupAttempts: number;
      lastError: string | null;
      deploymentId: number | null;
      platformHostname: string | null;
      ppidHostname: string | null;
      environment: string | null;
    }>;
    now: Date;
  }): PreviewSession {
    return this.transaction(() => {
      const session = this.getSession(input.sessionId);
      if (!session) fail("not_found", "Sesi tidak ditemukan");
      if (session.generation !== input.generation) {
        fail("stale_generation", "Callback sesi berasal dari generasi lama");
      }
      if (!input.from.includes(session.status)) {
        fail("conflict", `Transisi sesi dari ${session.status} ke ${input.to} ditolak`);
      }
      const fields = input.fields ?? {};
      this.db
        .prepare(
          `UPDATE preview_sessions SET
            status = ?, stop_reason = ?, stop_requested_at = ?, failure_reason = ?, run_url = ?,
            ready_at = ?, expires_at = ?, max_expires_at = ?, last_activity_at = ?,
            cleanup_started_at = ?, cleaned_at = ?, cleanup_attempts = ?, last_error = ?,
            deployment_id = ?, platform_hostname = ?, ppid_hostname = ?, environment = ?,
            updated_at = ?
           WHERE id = ? AND generation = ?`,
        )
        .run(
          input.to,
          fields.stopReason !== undefined ? fields.stopReason : session.stopReason,
          fields.stopRequestedAt !== undefined ? fields.stopRequestedAt : session.stopRequestedAt,
          fields.failureReason !== undefined ? fields.failureReason : session.failureReason,
          fields.runUrl !== undefined ? fields.runUrl : session.runUrl,
          fields.readyAt !== undefined ? fields.readyAt : session.readyAt,
          fields.expiresAt !== undefined ? fields.expiresAt : session.expiresAt,
          fields.maxExpiresAt !== undefined ? fields.maxExpiresAt : session.maxExpiresAt,
          fields.lastActivityAt !== undefined ? fields.lastActivityAt : session.lastActivityAt,
          fields.cleanupStartedAt !== undefined
            ? fields.cleanupStartedAt
            : session.cleanupStartedAt,
          fields.cleanedAt !== undefined ? fields.cleanedAt : session.cleanedAt,
          fields.cleanupAttempts !== undefined ? fields.cleanupAttempts : session.cleanupAttempts,
          fields.lastError !== undefined ? fields.lastError : session.lastError,
          fields.deploymentId !== undefined ? fields.deploymentId : session.deploymentId,
          fields.platformHostname !== undefined
            ? fields.platformHostname
            : session.platformHostname,
          fields.ppidHostname !== undefined ? fields.ppidHostname : session.ppidHostname,
          fields.environment !== undefined ? fields.environment : session.environment,
          iso(input.now),
          session.id,
          session.generation,
        );
      const updated = this.getSession(session.id);
      if (!updated) fail("not_found", "Sesi hilang setelah transisi");
      return updated;
    });
  }

  markSessionReady(input: {
    sessionId: number;
    generation: number;
    deploymentId?: number | null | undefined;
    environment?: string | undefined;
    platformHostname?: string | undefined;
    ppidHostname?: string | undefined;
    sessionTtlMs: number;
    maxSessionTtlMs: number;
    now: Date;
  }): PreviewSession {
    return this.transaction(() => {
      const session = this.getSession(input.sessionId);
      if (!session) fail("not_found", "Sesi tidak ditemukan");
      if (session.generation !== input.generation) {
        fail("stale_generation", "Callback sesi berasal dari generasi lama");
      }
      if (session.status !== "reserved" && session.status !== "provisioning") {
        fail("conflict", `Sesi tidak dapat siap dari status ${session.status}`);
      }
      const timestamp = iso(input.now);
      let expiresAt = session.expiresAt;
      let maxExpiresAt = session.maxExpiresAt;
      if (session.kind === "preview" && session.subscriptionKey !== null) {
        const subscription = this.getSubscriptionByKey(session.subscriptionKey);
        if (!subscription || !subscription.active) {
          fail("not_active", "Permintaan preview sudah tidak aktif");
        }
        if (subscription.headSha !== session.candidateSha) {
          fail("stale_generation", "Kandidat sesi bukan HEAD terkini");
        }
        if (
          subscription.isFork &&
          !this.hasApprovedFork(session.repositoryId, subscription.prNumber, session.candidateSha)
        ) {
          fail("forbidden", "Fork belum disetujui untuk SHA ini");
        }
        if (subscription.firstReadyAt === null) {
          expiresAt = new Date(input.now.getTime() + input.sessionTtlMs).toISOString();
          maxExpiresAt = new Date(input.now.getTime() + input.maxSessionTtlMs).toISOString();
          this.db
            .prepare(
              `UPDATE preview_subscriptions SET first_ready_at = ?, expires_at = ?, max_expires_at = ?, last_activity_at = ? WHERE repository_id = ? AND pr_number = ?`,
            )
            .run(
              timestamp,
              expiresAt,
              maxExpiresAt,
              timestamp,
              subscription.repositoryId,
              subscription.prNumber,
            );
        } else {
          expiresAt = subscription.expiresAt;
          maxExpiresAt = subscription.maxExpiresAt;
          this.db
            .prepare(
              "UPDATE preview_subscriptions SET last_activity_at = ? WHERE repository_id = ? AND pr_number = ?",
            )
            .run(timestamp, subscription.repositoryId, subscription.prNumber);
        }
      }
      this.db
        .prepare(
          `UPDATE preview_sessions SET status = 'ready', ready_at = ?, expires_at = ?, max_expires_at = ?,
            last_activity_at = ?, updated_at = ?, deployment_id = COALESCE(?, deployment_id),
            environment = COALESCE(?, environment), platform_hostname = COALESCE(?, platform_hostname),
            ppid_hostname = COALESCE(?, ppid_hostname), last_error = NULL
           WHERE id = ? AND generation = ?`,
        )
        .run(
          timestamp,
          expiresAt,
          maxExpiresAt,
          timestamp,
          timestamp,
          input.deploymentId ?? null,
          input.environment ?? null,
          input.platformHostname ?? null,
          input.ppidHostname ?? null,
          session.id,
          session.generation,
        );
      const updated = this.getSession(session.id);
      if (!updated) fail("not_found", "Sesi hilang setelah siap");
      this.recordEvent(
        "session_ready",
        { environment: updated.platformHostname, expiresAt },
        {
          sessionId: updated.id,
          generation: updated.generation,
          repositoryId: updated.repositoryId,
          prNumber: updated.prNumber,
          now: input.now,
        },
      );
      return updated;
    });
  }

  private getSubscriptionByKey(key: string): PreviewSubscription | null {
    const parts = key.split(":");
    if (parts.length !== 2) return null;
    const repositoryId = Number(parts[0]);
    const prNumber = Number(parts[1]);
    if (!Number.isSafeInteger(repositoryId) || !Number.isSafeInteger(prNumber)) return null;
    return this.getSubscription(repositoryId, prNumber);
  }

  private revokeRoutes(sessionId: number, now: Date, revoked: boolean): void {
    this.db
      .prepare(
        "UPDATE preview_routes SET state = ?, revoked_status = 410, updated_at = ? WHERE session_id = ? AND state = 'active'",
      )
      .run(revoked ? "revoked" : "active", iso(now), sessionId);
  }

  activateRoutes(
    sessionId: number,
    generation: number,
    routes: readonly {
      hostname: string;
      service: "platform" | "ppid-gateway";
      target: string;
    }[],
    now: Date = this.now(),
  ): PreviewRoute[] {
    return this.transaction(() => {
      const session = this.getSession(sessionId);
      if (!session || session.generation !== generation) {
        fail("stale_generation", "Rute sesi berasal dari generasi lama");
      }
      if (session.status !== "ready") fail("conflict", "Rute hanya untuk sesi siap");
      const timestamp = iso(now);
      const result: PreviewRoute[] = [];
      for (const route of routes) {
        if (!isValidHostname(route.hostname, { requireAlphaTld: true }))
          fail("invalid", "Hostname rute tidak valid");
        if (!route.target || /[\s\r\n]/.test(route.target))
          fail("invalid", "Target rute tidak valid");
        this.db
          .prepare(
            `INSERT INTO preview_routes (hostname, session_id, generation, service, target, state, revoked_status, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, 'active', 410, ?, ?)
             ON CONFLICT(hostname) DO UPDATE SET
               session_id = excluded.session_id, generation = excluded.generation,
               service = excluded.service, target = excluded.target, state = 'active',
               revoked_status = 410, updated_at = excluded.updated_at`,
          )
          .run(
            route.hostname,
            sessionId,
            generation,
            route.service,
            route.target,
            timestamp,
            timestamp,
          );
        const row = this.db
          .prepare("SELECT * FROM preview_routes WHERE hostname = ?")
          .get(route.hostname);
        if (row === undefined) fail("not_found", "Rute tidak tersimpan");
        result.push(mapRoute(row));
      }
      return result;
    });
  }

  revokeSessionRoutes(
    sessionId: number,
    now: Date = this.now(),
    status: 404 | 410 = 410,
  ): PreviewRoute[] {
    return this.transaction(() => {
      this.db
        .prepare(
          "UPDATE preview_routes SET state = 'revoked', revoked_status = ?, updated_at = ? WHERE session_id = ? AND state = 'active'",
        )
        .run(status, iso(now), sessionId);
      return this.db
        .prepare("SELECT * FROM preview_routes WHERE session_id = ?")
        .all(sessionId)
        .map(mapRoute);
    });
  }

  lookupRoute(hostname: string): PreviewRoute | null {
    const normalized = hostname.trim().toLowerCase();
    if (!isValidHostname(normalized, { requireAlphaTld: true })) return null;
    const row = this.db.prepare("SELECT * FROM preview_routes WHERE hostname = ?").get(normalized);
    return row === undefined ? null : mapRoute(row);
  }

  listRoutes(): PreviewRoute[] {
    return this.db.prepare("SELECT * FROM preview_routes ORDER BY hostname").all().map(mapRoute);
  }

  completeSessionCleanup(input: {
    sessionId: number;
    generation: number;
    ok: boolean;
    residue?: readonly string[] | undefined;
    now: Date;
  }): PreviewSession {
    return this.transaction(() => {
      const session = this.getSession(input.sessionId);
      if (!session) fail("not_found", "Sesi tidak ditemukan");
      if (session.generation !== input.generation) {
        fail("stale_generation", "Cleanup berasal dari generasi lama");
      }
      if (session.status !== "stopping" && session.status !== "cleaning") {
        fail("conflict", `Cleanup tidak dapat menyelesaikan status ${session.status}`);
      }
      const timestamp = iso(input.now);
      const attempts = session.cleanupAttempts + 1;
      if (!input.ok) {
        const residue =
          input.residue && input.residue.length > 0 ? input.residue.join("; ") : "Cleanup gagal";
        this.db
          .prepare(
            `UPDATE preview_sessions SET status = 'failed', cleanup_attempts = ?, cleaned_at = ?,
              updated_at = ?, last_error = ?, failure_reason = COALESCE(failure_reason, ?)
             WHERE id = ? AND generation = ?`,
          )
          .run(attempts, timestamp, timestamp, residue, residue, session.id, session.generation);
        this.blockSlot(session.id, residue);
        if (session.kind === "preview" && session.subscriptionKey !== null) {
          const subscription = this.getSubscriptionByKey(session.subscriptionKey);
          if (subscription) {
            this.enqueueComment(subscription.repositoryId, subscription.prNumber, input.now);
          }
        }
        this.recordEvent(
          "cleanup_failed",
          { residue, attempts, slotBlocked: true },
          {
            sessionId: session.id,
            generation: session.generation,
            repositoryId: session.repositoryId,
            prNumber: session.prNumber,
            now: input.now,
          },
        );
        const failed = this.getSession(session.id);
        if (!failed) fail("not_found", "Sesi hilang");
        return failed;
      }
      this.db
        .prepare(
          `UPDATE preview_sessions SET status = 'cleaned', cleanup_attempts = ?, cleaned_at = ?,
            updated_at = ?, last_error = NULL WHERE id = ? AND generation = ?`,
        )
        .run(attempts, timestamp, timestamp, session.id, session.generation);
      this.clearSlotBlock();
      this.handleCleanupEffects(session, timestamp, input.now);
      this.recordEvent(
        "cleanup_verified",
        { attempts, stopReason: session.stopReason },
        {
          sessionId: session.id,
          generation: session.generation,
          repositoryId: session.repositoryId,
          prNumber: session.prNumber,
          now: input.now,
        },
      );
      const cleaned = this.getSession(session.id);
      if (!cleaned) fail("not_found", "Sesi hilang setelah cleanup");
      return cleaned;
    });
  }

  private handleCleanupEffects(session: PreviewSession, timestamp: string, now: Date): void {
    if (session.kind === "nightly") {
      if (session.reservationId !== null) {
        this.db
          .prepare(
            "UPDATE nightly_reservations SET status = 'released' WHERE id = ? AND status = 'active'",
          )
          .run(session.reservationId);
      }
      return;
    }
    if (session.subscriptionKey === null) return;
    const subscription = this.getSubscriptionByKey(session.subscriptionKey);
    if (!subscription) return;
    this.db
      .prepare(
        "UPDATE preview_subscriptions SET active_session_id = NULL WHERE repository_id = ? AND pr_number = ? AND active_session_id = ?",
      )
      .run(subscription.repositoryId, subscription.prNumber, session.id);
    const reason = session.stopReason;
    if (reason === "nightly_preempt") {
      if (
        subscription.active &&
        subscription.expiresAt !== null &&
        Date.parse(subscription.expiresAt) > now.getTime() &&
        subscription.candidateState === "ci_passed"
      ) {
        this.db
          .prepare(
            `UPDATE preview_subscriptions SET restore_eligible = 1,
              restore_expires_at = expires_at, restore_max_expires_at = max_expires_at
             WHERE repository_id = ? AND pr_number = ?`,
          )
          .run(subscription.repositoryId, subscription.prNumber);
      } else if (subscription.active) {
        this.stopPreviewInternal(subscription.repositoryId, subscription.prNumber, "expired", now);
      }
      this.enqueueComment(subscription.repositoryId, subscription.prNumber, now);
      return;
    }
    if (reason === "upgrade" || reason === "rebuild") {
      if (subscription.active && subscription.candidateState === "ci_passed") {
        this.db
          .prepare(
            "UPDATE preview_subscriptions SET restore_eligible = 0, restore_expires_at = NULL, restore_max_expires_at = NULL WHERE repository_id = ? AND pr_number = ?",
          )
          .run(subscription.repositoryId, subscription.prNumber);
      }
      this.enqueueComment(subscription.repositoryId, subscription.prNumber, now);
      return;
    }
    if (
      reason === "stop" ||
      reason === "closed" ||
      reason === "merged" ||
      reason === "target_changed" ||
      reason === "expired" ||
      reason === "idle" ||
      reason === "takeover"
    ) {
      if (subscription.active) {
        this.stopPreviewInternal(subscription.repositoryId, subscription.prNumber, reason, now);
      }
      return;
    }
    if (reason === "start_failed" || reason === "restart_reconcile") {
      if (subscription.active) {
        this.stopPreviewInternal(subscription.repositoryId, subscription.prNumber, reason, now);
      } else {
        this.enqueueComment(subscription.repositoryId, subscription.prNumber, now);
      }
    }
    void timestamp;
  }

  beginSessionStop(input: {
    sessionId: number;
    generation: number;
    reason: StopReason;
    now: Date;
  }): PreviewSession {
    return this.transaction(() => {
      const session = this.getSession(input.sessionId);
      if (!session) fail("not_found", "Sesi tidak ditemukan");
      if (session.generation !== input.generation) {
        fail("stale_generation", "Penghentian berasal dari generasi lama");
      }
      if (session.status === "stopping" || session.status === "cleaning") return session;
      if (session.status === "cleaned" || session.status === "failed") {
        fail("conflict", `Sesi sudah berstatus ${session.status}`);
      }
      const timestamp = iso(input.now);
      this.db
        .prepare(
          `UPDATE preview_sessions SET status = 'stopping', stop_reason = COALESCE(stop_reason, ?),
            stop_requested_at = COALESCE(stop_requested_at, ?), cleanup_started_at = COALESCE(cleanup_started_at, ?),
            updated_at = ? WHERE id = ? AND generation = ?`,
        )
        .run(input.reason, timestamp, timestamp, timestamp, session.id, session.generation);
      this.revokeRoutes(session.id, input.now, true);
      if (session.kind === "preview" && session.repositoryId && session.prNumber !== null) {
        const existingComment = this.getSubscription(session.repositoryId, session.prNumber);
        if (existingComment) {
          this.enqueueComment(session.repositoryId, session.prNumber, input.now);
        }
      }
      if (session.deploymentId !== null) {
        this.enqueueOutbox(
          `deployment:inactive:${String(session.id)}:${String(session.generation)}`,
          "deployment_status",
          session.repositoryId,
          session.prNumber ?? 0,
          {
            action: "status",
            sessionId: session.id,
            generation: session.generation,
            deploymentId: session.deploymentId,
            state: "inactive",
            environment: session.environment,
          },
          input.now,
        );
      }
      this.recordEvent(
        "session_stopping",
        { reason: input.reason },
        {
          sessionId: session.id,
          generation: session.generation,
          repositoryId: session.repositoryId,
          prNumber: session.prNumber,
          now: input.now,
        },
      );
      const updated = this.getSession(session.id);
      if (!updated) fail("not_found", "Sesi hilang");
      return updated;
    });
  }

  abortReservedSession(input: {
    sessionId: number;
    generation: number;
    reason: StopReason;
    now: Date;
  }): PreviewSession {
    return this.transaction(() => {
      const session = this.getSession(input.sessionId);
      if (!session) fail("not_found", "Sesi tidak ditemukan");
      if (session.generation !== input.generation) {
        fail("stale_generation", "Pembatalan berasal dari generasi lama");
      }
      if (session.status !== "reserved") {
        fail("conflict", `Hanya sesi reserved yang dapat dibatalkan dari ${session.status}`);
      }
      const timestamp = iso(input.now);
      this.db
        .prepare(
          "UPDATE preview_sessions SET status = 'cleaned', stop_reason = ?, stop_requested_at = ?, cleaned_at = ?, updated_at = ?, last_error = ? WHERE id = ? AND generation = ?",
        )
        .run(
          input.reason,
          timestamp,
          timestamp,
          timestamp,
          input.reason,
          session.id,
          session.generation,
        );
      if (session.subscriptionKey !== null) {
        const subscription = this.getSubscriptionByKey(session.subscriptionKey);
        if (subscription && subscription.activeSessionId === session.id) {
          this.db
            .prepare(
              "UPDATE preview_subscriptions SET active_session_id = NULL, restore_eligible = 0, restore_expires_at = NULL, restore_max_expires_at = NULL WHERE repository_id = ? AND pr_number = ?",
            )
            .run(subscription.repositoryId, subscription.prNumber);
        }
      }
      if (session.kind === "nightly" && session.reservationId !== null) {
        this.db
          .prepare(
            "UPDATE nightly_reservations SET status = 'waiting', granted_at = NULL, session_id = NULL WHERE id = ? AND status = 'granted'",
          )
          .run(session.reservationId);
      }
      this.recordEvent(
        "session_reservation_aborted",
        { reason: input.reason },
        {
          sessionId: session.id,
          generation: session.generation,
          repositoryId: session.repositoryId,
          prNumber: session.prNumber,
          now: input.now,
        },
      );
      const updated = this.getSession(session.id);
      if (!updated) fail("not_found", "Sesi hilang");
      return updated;
    });
  }

  assertNightlyReservation(input: {
    repositoryId: number;
    runId: number;
    runAttempt: number;
    candidateSha: string;
    expectedMainSha: string;
  }): { reservation: NightlyReservation; session: PreviewSession } {
    if (this.isSlotBlocked()) {
      fail("slot_blocked", `Slot host diblokir: ${this.slotBlockReason() ?? "tidak diketahui"}`);
    }
    const reservation = this.getNightlyReservation(
      input.repositoryId,
      input.runId,
      input.runAttempt,
    );
    if (!reservation) fail("not_found", "Reservasi slot nightly tidak ditemukan");
    if (reservation.status !== "granted" && reservation.status !== "active") {
      fail("conflict", `Reservasi nightly belum mendapat slot (${reservation.status})`);
    }
    if (
      reservation.candidateSha !== input.candidateSha ||
      reservation.expectedMainSha !== input.expectedMainSha
    ) {
      fail("conflict", "Identitas kandidat reservasi nightly tidak cocok");
    }
    if (reservation.sessionId === null) fail("conflict", "Reservasi nightly tidak memiliki sesi");
    const session = this.getSession(reservation.sessionId);
    if (!session || session.kind !== "nightly") fail("not_found", "Sesi nightly tidak ditemukan");
    if (
      session.status !== "reserved" &&
      session.status !== "provisioning" &&
      session.status !== "ready" &&
      session.status !== "stopping" &&
      session.status !== "cleaning"
    ) {
      fail("conflict", `Sesi nightly sudah berstatus ${session.status}`);
    }
    return { reservation, session };
  }

  activateNightlyProvision(input: {
    repositoryId: number;
    runId: number;
    runAttempt: number;
    candidateSha: string;
    expectedMainSha: string;
    now: Date;
  }): { reservation: NightlyReservation; session: PreviewSession } {
    return this.transaction(() => {
      const { reservation, session } = this.assertNightlyReservation(input);
      if (session.status === "reserved") {
        this.db
          .prepare(
            "UPDATE preview_sessions SET status = 'provisioning', updated_at = ? WHERE id = ? AND generation = ? AND status = 'reserved'",
          )
          .run(iso(input.now), session.id, session.generation);
      }
      if (reservation.status === "granted") {
        this.db
          .prepare(
            "UPDATE nightly_reservations SET status = 'active' WHERE id = ? AND status = 'granted'",
          )
          .run(reservation.id);
      }
      const updatedSession = this.getSession(session.id);
      const updatedReservation = this.getNightlyReservation(
        input.repositoryId,
        input.runId,
        input.runAttempt,
      );
      if (!updatedSession || !updatedReservation) fail("not_found", "Data nightly hilang");
      return { reservation: updatedReservation, session: updatedSession };
    });
  }

  recordNightlyCleanupResult(input: {
    repositoryId: number;
    runId: number;
    runAttempt: number;
    ok: boolean;
    residue?: readonly string[] | undefined;
    now: Date;
  }): { reservation: NightlyReservation; session: PreviewSession } {
    return this.transaction(() => {
      const reservation = this.getNightlyReservation(
        input.repositoryId,
        input.runId,
        input.runAttempt,
      );
      if (!reservation || reservation.sessionId === null) {
        fail("not_found", "Reservasi nightly tidak ditemukan");
      }
      const session = this.getSession(reservation.sessionId);
      if (!session) fail("not_found", "Sesi nightly tidak ditemukan");
      const timestamp = iso(input.now);
      if (input.ok) {
        this.db
          .prepare(
            "UPDATE nightly_reservations SET cleanup_ok = 1, cleanup_residue = NULL WHERE id = ?",
          )
          .run(reservation.id);
        this.db
          .prepare(
            "UPDATE preview_sessions SET status = 'cleaning', cleanup_started_at = COALESCE(cleanup_started_at, ?), updated_at = ?, last_error = NULL WHERE id = ? AND generation = ? AND status != 'cleaned'",
          )
          .run(timestamp, timestamp, session.id, session.generation);
        if (this.isSlotBlocked()) this.clearSlotBlock();
      } else {
        const residue =
          input.residue && input.residue.length > 0
            ? input.residue.join("; ")
            : "Cleanup nightly gagal";
        this.db
          .prepare(
            "UPDATE nightly_reservations SET cleanup_ok = 0, cleanup_residue = ? WHERE id = ?",
          )
          .run(residue, reservation.id);
        this.db
          .prepare(
            "UPDATE preview_sessions SET status = 'failed', cleanup_attempts = cleanup_attempts + 1, cleaned_at = ?, updated_at = ?, last_error = ? WHERE id = ? AND generation = ?",
          )
          .run(timestamp, timestamp, residue, session.id, session.generation);
        this.blockSlot(session.id, residue);
      }
      const updatedSession = this.getSession(session.id);
      const updatedReservation = this.getNightlyReservation(
        input.repositoryId,
        input.runId,
        input.runAttempt,
      );
      if (!updatedSession || !updatedReservation) fail("not_found", "Data nightly hilang");
      return { reservation: updatedReservation, session: updatedSession };
    });
  }

  releaseNightlyReservation(input: {
    repositoryId: number;
    runId: number;
    runAttempt: number;
    runnerRemoved: boolean;
    now: Date;
  }): { reservation: NightlyReservation; session: PreviewSession } {
    return this.transaction(() => {
      const reservation = this.getNightlyReservation(
        input.repositoryId,
        input.runId,
        input.runAttempt,
      );
      if (!reservation || reservation.sessionId === null) {
        fail("not_found", "Reservasi nightly tidak ditemukan");
      }
      const session = this.getSession(reservation.sessionId);
      if (!session) fail("not_found", "Sesi nightly tidak ditemukan");
      if (reservation.status === "released") {
        return { reservation, session };
      }
      if (!input.runnerRemoved) {
        fail("forbidden", "Penghapusan runner belum terbukti; slot tidak boleh dilepas");
      }
      const row = this.db
        .prepare("SELECT cleanup_ok FROM nightly_reservations WHERE id = ?")
        .get(reservation.id);
      const cleanupOk = row === undefined ? null : row["cleanup_ok"];
      if (cleanupOk !== 1 && cleanupOk !== 1n) {
        fail("conflict", "Cleanup host belum terverifikasi");
      }
      const timestamp = iso(input.now);
      this.db
        .prepare("UPDATE nightly_reservations SET status = 'released' WHERE id = ?")
        .run(reservation.id);
      this.db
        .prepare(
          "UPDATE preview_sessions SET status = 'cleaned', cleaned_at = COALESCE(cleaned_at, ?), updated_at = ?, last_error = NULL WHERE id = ? AND generation = ?",
        )
        .run(timestamp, timestamp, session.id, session.generation);
      this.clearSlotBlock();
      this.recordEvent(
        "nightly_released",
        { runnerRemoved: true },
        {
          sessionId: session.id,
          generation: session.generation,
          repositoryId: session.repositoryId,
          now: input.now,
        },
      );
      const updatedSession = this.getSession(session.id);
      const updatedReservation = this.getNightlyReservation(
        input.repositoryId,
        input.runId,
        input.runAttempt,
      );
      if (!updatedSession || !updatedReservation) fail("not_found", "Data nightly hilang");
      return { reservation: updatedReservation, session: updatedSession };
    });
  }

  finalizeNightlyCleanup(input: {
    repositoryId: number;
    runId: number;
    runAttempt: number;
    ok: boolean;
    residue?: readonly string[] | undefined;
    now: Date;
  }): { reservation: NightlyReservation; session: PreviewSession } | null {
    return this.transaction(() => {
      const reservation = this.getNightlyReservation(
        input.repositoryId,
        input.runId,
        input.runAttempt,
      );
      if (!reservation || reservation.sessionId === null) return null;
      const session = this.getSession(reservation.sessionId);
      if (!session) return null;
      const timestamp = iso(input.now);
      if (input.ok) {
        if (session.status !== "cleaned") {
          this.db
            .prepare(
              `UPDATE preview_sessions SET status = 'cleaned', cleanup_attempts = cleanup_attempts + 1,
                cleaned_at = ?, updated_at = ?, last_error = NULL WHERE id = ? AND generation = ?`,
            )
            .run(timestamp, timestamp, session.id, session.generation);
        }
        this.db
          .prepare("UPDATE nightly_reservations SET status = 'released' WHERE id = ?")
          .run(reservation.id);
        this.clearSlotBlock();
        if (session.deploymentId !== null) {
          this.enqueueOutbox(
            `deployment:inactive:${String(session.id)}:${String(session.generation)}`,
            "deployment_status",
            session.repositoryId,
            session.prNumber ?? 0,
            {
              deploymentId: session.deploymentId,
              state: "inactive",
              environment: session.environment,
            },
            input.now,
          );
        }
      } else {
        const reason =
          input.residue && input.residue.length > 0
            ? input.residue.join("; ")
            : "Cleanup nightly gagal";
        this.db
          .prepare(
            `UPDATE preview_sessions SET status = 'failed', cleanup_attempts = cleanup_attempts + 1,
              cleaned_at = ?, updated_at = ?, last_error = ? WHERE id = ? AND generation = ?`,
          )
          .run(timestamp, timestamp, reason, session.id, session.generation);
        this.blockSlot(session.id, reason);
      }
      const updatedSession = this.getSession(session.id);
      const updatedReservation = this.getNightlyReservation(
        input.repositoryId,
        input.runId,
        input.runAttempt,
      );
      if (!updatedSession || !updatedReservation) return null;
      return { reservation: updatedReservation, session: updatedSession };
    });
  }

  markSessionProvisioning(input: {
    sessionId: number;
    generation: number;
    now: Date;
  }): PreviewSession {
    return this.transitionSession({
      sessionId: input.sessionId,
      generation: input.generation,
      from: ["reserved"],
      to: "provisioning",
      now: input.now,
    });
  }

  markSessionCleanupFailedRetry(sessionId: number, now: Date): PreviewSession {
    return this.transaction(() => {
      const session = this.getSession(sessionId);
      if (!session) fail("not_found", "Sesi tidak ditemukan");
      if (session.status !== "failed") {
        fail("conflict", "Hanya sesi gagal yang dapat diulang cleanup");
      }
      const timestamp = iso(now);
      this.db
        .prepare(
          "UPDATE preview_sessions SET status = 'stopping', cleanup_started_at = COALESCE(cleanup_started_at, ?), stop_reason = COALESCE(stop_reason, 'restart_reconcile'), updated_at = ? WHERE id = ?",
        )
        .run(timestamp, timestamp, session.id);
      const updated = this.getSession(session.id);
      if (!updated) fail("not_found", "Sesi hilang");
      return updated;
    });
  }

  expireDue(
    now: Date,
    idleTimeoutMs: number,
  ): { stoppedSessions: PreviewSession[]; expiredSubscriptions: PreviewSubscription[] } {
    return this.transaction(() => {
      const stoppedSessions: PreviewSession[] = [];
      const expiredSubscriptions: PreviewSubscription[] = [];
      const subscriptions = this.listSubscriptions().filter((entry) => entry.active);
      for (const subscription of subscriptions) {
        if (
          subscription.expiresAt !== null &&
          Date.parse(subscription.expiresAt) <= now.getTime()
        ) {
          const stopped = this.stopPreviewInternal(
            subscription.repositoryId,
            subscription.prNumber,
            "expired",
            now,
          );
          if (stopped) expiredSubscriptions.push(stopped);
          if (stopped?.activeSessionId !== null && stopped?.activeSessionId !== undefined) {
            const session = this.getSession(stopped.activeSessionId);
            if (session) stoppedSessions.push(session);
          }
          continue;
        }
        if (subscription.activeSessionId === null) continue;
        const session = this.getSession(subscription.activeSessionId);
        if (!session || session.status !== "ready") continue;
        const lastActivity = this.effectiveLastActivity(subscription, session);
        if (now.getTime() - Date.parse(lastActivity) >= idleTimeoutMs) {
          const stopped = this.stopPreviewInternal(
            subscription.repositoryId,
            subscription.prNumber,
            "idle",
            now,
          );
          if (stopped) expiredSubscriptions.push(stopped);
          const updatedSession = this.getSession(session.id);
          if (updatedSession) stoppedSessions.push(updatedSession);
        }
      }
      return { stoppedSessions, expiredSubscriptions };
    });
  }

  effectiveLastActivity(subscription: PreviewSubscription, session: PreviewSession): string {
    const candidates = [
      subscription.lastActivityAt,
      session.lastActivityAt ?? session.readyAt ?? session.createdAt,
    ];
    const streamLatest = this.maxStreamSeenAt(session.id, session.generation);
    if (streamLatest !== null) candidates.push(streamLatest);
    let latest = candidates[0] ?? new Date(0).toISOString();
    for (const candidate of candidates) {
      if (Date.parse(candidate) > Date.parse(latest)) latest = candidate;
    }
    return latest;
  }

  dequeueReservationCandidate(): {
    session: PreviewSession;
    takeoversToCancel: number[];
    takeoversToConsume: number[];
  } | null {
    return this.transaction(() => {
      const takeoversToCancel: number[] = [];
      const takeoversToConsume: number[] = [];
      const now = this.now();
      const active = this.getActiveSession();
      if (active) return null;
      if (this.getActiveNightlyOwner()) return null;
      const reservation = this.waitingNightlyReservations()[0];
      if (reservation) {
        const session = this.reserveSession({
          kind: "nightly",
          repositoryId: reservation.repositoryId,
          repository: reservation.repository,
          candidateSha: reservation.candidateSha,
          reservationId: reservation.id,
          runId: reservation.runId,
          runAttempt: reservation.runAttempt,
          owner: `nightly:${String(reservation.runId)}-${String(reservation.runAttempt)}`,
          hostLockOwner: `broker:${String(reservation.runId)}-${String(reservation.runAttempt)}`,
          hostLockRunKey: `${String(reservation.runId)}-${String(reservation.runAttempt)}`,
          now,
        });
        this.markNightlyReservationStatus(reservation.id, "granted", {
          grantedAt: now,
          sessionId: session.id,
          expiresAt: new Date(now.getTime() + 60 * 60 * 1000),
        });
        return { session, takeoversToCancel, takeoversToConsume };
      }
      const takeovers = this.pendingTakeovers();
      for (const takeover of takeovers) {
        const subscription = this.getSubscription(takeover.repositoryId, takeover.prNumber);
        const replaced = this.getSession(takeover.replacedSessionId);
        if (
          !subscription ||
          !subscription.active ||
          subscription.headSha !== takeover.targetSha ||
          !replaced ||
          replaced.generation !== takeover.replacedSessionGeneration ||
          !(
            ["ready", "provisioning", "reserved", "stopping", "cleaning"].includes(
              replaced.status,
            ) ||
            (replaced.status === "cleaned" && replaced.stopReason === "takeover")
          )
        ) {
          this.resolveTakeover(takeover.id, "cancelled", now);
          continue;
        }
        if (
          subscription.candidateState !== "ci_passed" ||
          (subscription.isFork &&
            !this.hasApprovedFork(
              subscription.repositoryId,
              subscription.prNumber,
              subscription.headSha,
            ))
        ) {
          continue;
        }
        if (
          subscription.expiresAt !== null &&
          Date.parse(subscription.expiresAt) <= now.getTime()
        ) {
          continue;
        }
        if (
          replaced.status === "ready" ||
          replaced.status === "reserved" ||
          replaced.status === "provisioning" ||
          replaced.status === "stopping" ||
          replaced.status === "cleaning"
        ) {
          return null;
        }
        const session = this.reserveSession({
          kind: "preview",
          repositoryId: subscription.repositoryId,
          repository: subscription.repository,
          prNumber: subscription.prNumber,
          candidateSha: subscription.headSha,
          baseSha: subscription.baseSha,
          actorId: takeover.actorId,
          actorLogin: takeover.actorLogin,
          owner: `preview:${String(subscription.prNumber)}:takeover`,
          hostLockOwner: `preview:${String(subscription.prNumber)}`,
          hostLockRunKey: `preview-${String(subscription.prNumber)}`,
          now,
        });
        this.resolveTakeover(takeover.id, "consumed", now);
        takeoversToConsume.push(takeover.id);
        return { session, takeoversToCancel, takeoversToConsume };
      }
      const normal = this.db
        .prepare(
          `SELECT * FROM preview_subscriptions
           WHERE active = 1 AND active_session_id IS NULL AND candidate_state = 'ci_passed'
             AND restore_eligible = 0
           ORDER BY COALESCE(candidate_ready_at, '9999'), requested_at, pr_number`,
        )
        .all()
        .map(mapSubscription);
      for (const subscription of normal) {
        if (subscription.expiresAt !== null && Date.parse(subscription.expiresAt) <= now.getTime())
          continue;
        if (
          subscription.isFork &&
          !this.hasApprovedFork(
            subscription.repositoryId,
            subscription.prNumber,
            subscription.headSha,
          )
        ) {
          continue;
        }
        const session = this.reserveSession({
          kind: "preview",
          repositoryId: subscription.repositoryId,
          repository: subscription.repository,
          prNumber: subscription.prNumber,
          candidateSha: subscription.headSha,
          baseSha: subscription.baseSha,
          actorId: subscription.requestedByActorId,
          actorLogin: subscription.requestedByLogin,
          owner: `preview:${String(subscription.prNumber)}`,
          hostLockOwner: `preview:${String(subscription.prNumber)}`,
          hostLockRunKey: `preview-${String(subscription.prNumber)}`,
          now,
        });
        return { session, takeoversToCancel, takeoversToConsume };
      }
      const restores = this.db
        .prepare(
          `SELECT * FROM preview_subscriptions
           WHERE active = 1 AND active_session_id IS NULL AND candidate_state = 'ci_passed'
             AND restore_eligible = 1 ORDER BY COALESCE(candidate_ready_at, '9999'), requested_at, pr_number`,
        )
        .all()
        .map(mapSubscription);
      for (const subscription of restores) {
        if (subscription.expiresAt !== null && Date.parse(subscription.expiresAt) <= now.getTime())
          continue;
        if (
          subscription.isFork &&
          !this.hasApprovedFork(
            subscription.repositoryId,
            subscription.prNumber,
            subscription.headSha,
          )
        ) {
          continue;
        }
        this.db
          .prepare(
            "UPDATE preview_subscriptions SET restore_eligible = 0, restore_expires_at = NULL, restore_max_expires_at = NULL, request_source = 'restore' WHERE repository_id = ? AND pr_number = ?",
          )
          .run(subscription.repositoryId, subscription.prNumber);
        const session = this.reserveSession({
          kind: "preview",
          repositoryId: subscription.repositoryId,
          repository: subscription.repository,
          prNumber: subscription.prNumber,
          candidateSha: subscription.headSha,
          baseSha: subscription.baseSha,
          actorId: subscription.requestedByActorId,
          actorLogin: subscription.requestedByLogin,
          owner: `preview:${String(subscription.prNumber)}:restore`,
          hostLockOwner: `preview:${String(subscription.prNumber)}`,
          hostLockRunKey: `preview-${String(subscription.prNumber)}`,
          now,
        });
        return { session, takeoversToCancel, takeoversToConsume };
      }
      return null;
    });
  }

  setCommentId(repositoryId: number, prNumber: number, commentId: number): void {
    this.db
      .prepare(
        "UPDATE preview_subscriptions SET comment_id = ? WHERE repository_id = ? AND pr_number = ?",
      )
      .run(commentId, repositoryId, prNumber);
  }

  fingerprint(): string {
    const rows = this.db
      .prepare(
        "SELECT repository_id, pr_number, active, head_sha, candidate_state, generation, active_session_id FROM preview_subscriptions ORDER BY repository_id, pr_number",
      )
      .all();
    return sha256Text(stableDigest(rows));
  }
}

export function previewQueueDatabaseFile(stateRoot: string): string {
  return path.join(path.resolve(stateRoot), "preview", "queue.sqlite3");
}

export function summarizeQueueState(queue: PreviewQueueStore): Record<string, unknown> {
  return {
    schemaVersion: queue.getMeta("schemaVersion"),
    fingerprint: queue.fingerprint(),
    slotBlocked: queue.isSlotBlocked(),
    activeSession: queue.getActiveSession(),
    subscriptions: queue.listSubscriptions(),
    routes: queue.listRoutes(),
    sessions: queue.listSessions(),
    pendingOutbox: queue.listPendingOutbox(),
    lastEvents: queue.listEvents(20),
  };
}
