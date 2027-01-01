import {
  previewEnvironmentName,
  previewPlatformHostname,
  previewPlatformOrigin,
  previewPpidHostname,
} from "./preview-contract.ts";
import type { PreviewContract } from "./preview-contract.ts";
import { PreviewError } from "./preview-queue.ts";
import type {
  PreviewQueueStore,
  PreviewSession,
  PreviewSubscription,
  StopReason,
  TakeoverRequest,
} from "./preview-queue.ts";
import {
  acquirePreviewSessionLock,
  attachHostLockFile,
  heartbeatPreviewSessionLock,
  previewHostLockActive,
  previewLockMatchesSession,
  readPreviewHostLock,
  releasePreviewSessionLock,
  validatePreviewStartProof,
  validatePreviewStopProof,
} from "./preview-runtime.ts";
import type {
  PreviewHostInspection,
  PreviewRuntimeAdapter,
  PreviewStartResult,
  PreviewStopResult,
} from "./preview-runtime.ts";
import type { HostLockHandle } from "./runtime.ts";
import { readMaintenanceState } from "./maintenance-lock.ts";
import { dropPreviewPrivateCacheIndex } from "./preview-cache-retention.ts";

const DEFAULT_HOST_LOCK_TTL_MS = 30 * 60 * 1000;

export interface PreviewPermissionRequest {
  repositoryId: number;
  prNumber: number;
  actorId: number;
  actorLogin: string;
  requirement: "manage" | "maintain";
}

export interface PreviewSchedulerOptions {
  queue: PreviewQueueStore;
  contract: PreviewContract;
  runtime: PreviewRuntimeAdapter;
  stateRoot: string;
  now?: (() => Date) | undefined;
  hostLockTtlMs?: number | undefined;
  cacheRoot?: string | undefined;
  authorizeActor: (request: PreviewPermissionRequest) => Promise<boolean>;
}

export interface PreviewTickResult {
  now: string;
  active: PreviewSession | null;
  stopped: PreviewSession | null;
  started: PreviewSession | null;
  blocked: boolean;
  blockedReason: string | null;
  permissionDenied: boolean;
  lockBusy: boolean;
  failure: string | null;
  waitingNightly: number;
  queuedPreviews: number;
}

export interface PreviewReconcileResult {
  ok: boolean;
  blocked: boolean;
  blockedReason: string | null;
  session: PreviewSession | null;
  errors: string[];
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isStaleGeneration(error: unknown): boolean {
  return error instanceof PreviewError && error.code === "stale_generation";
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`${label} melewati batas waktu`));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export class PreviewScheduler {
  private readonly queue: PreviewQueueStore;
  private readonly contract: PreviewContract;
  private readonly runtime: PreviewRuntimeAdapter;
  private readonly stateRoot: string;
  private readonly now: () => Date;
  private readonly hostLockTtlMs: number;
  private readonly cacheRoot: string | undefined;
  private readonly authorizeActor: (request: PreviewPermissionRequest) => Promise<boolean>;
  private tickPromise: Promise<PreviewTickResult> | null = null;

  constructor(options: PreviewSchedulerOptions) {
    this.queue = options.queue;
    this.contract = options.contract;
    this.runtime = options.runtime;
    this.stateRoot = options.stateRoot;
    this.now = options.now ?? (() => new Date());
    this.hostLockTtlMs = options.hostLockTtlMs ?? DEFAULT_HOST_LOCK_TTL_MS;
    this.cacheRoot = options.cacheRoot;
    this.authorizeActor = options.authorizeActor;
  }

  tick(): Promise<PreviewTickResult> {
    if (this.tickPromise) return this.tickPromise;
    const run = (async (): Promise<PreviewTickResult> => {
      try {
        return await this.runTick();
      } finally {
        this.tickPromise = null;
      }
    })();
    this.tickPromise = run;
    return run;
  }

  private baseResult(now: Date): PreviewTickResult {
    return {
      now: now.toISOString(),
      active: null,
      stopped: null,
      started: null,
      blocked: this.queue.isSlotBlocked(),
      blockedReason: this.queue.slotBlockReason(),
      permissionDenied: false,
      lockBusy: false,
      failure: null,
      waitingNightly: this.queue.waitingNightlyReservations().length,
      queuedPreviews: this.queue
        .listSubscriptions()
        .filter(
          (subscription) =>
            subscription.active &&
            subscription.activeSessionId === null &&
            subscription.candidateState === "ci_passed",
        ).length,
    };
  }

  private async runTick(): Promise<PreviewTickResult> {
    const now = this.now();
    const result = this.baseResult(now);
    const maintenance = readMaintenanceState(this.stateRoot, now);
    if (maintenance.active) {
      result.blocked = true;
      result.blockedReason = maintenance.reason ?? "Host sedang dalam pemeliharaan";
      result.active = this.queue.getActiveSession();
      return result;
    }
    this.queue.expireDue(now, this.contract.idleTimeoutMs);
    this.queue.cancelStaleNightlyReservations(
      now,
      this.contract.buildTimeoutMs +
        this.contract.startupTimeoutMs +
        this.contract.cleanupTimeoutMs +
        60 * 60 * 1000,
    );
    if (this.queue.isSlotBlocked()) {
      result.blocked = true;
      result.blockedReason = this.queue.slotBlockReason();
      return result;
    }
    const nightlyOwner = this.queue.getActiveNightlyOwner();
    if (nightlyOwner) {
      result.active = nightlyOwner.session;
      return result;
    }
    const active = this.queue.getActiveSession();
    if (active) {
      result.active = active;
      const snapshot = readPreviewHostLock(this.stateRoot);
      if (!previewLockMatchesSession(snapshot, active) || !previewHostLockActive(snapshot, now)) {
        this.queue.revokeSessionRoutes(active.id, now, 410);
        if (
          active.status === "ready" ||
          active.status === "provisioning" ||
          active.status === "reserved"
        ) {
          try {
            this.queue.beginSessionStop({
              sessionId: active.id,
              generation: active.generation,
              reason: "restart_reconcile",
              now,
            });
          } catch {
            void 0;
          }
        }
        const reason = "Kunci host tidak dapat diverifikasi untuk sesi aktif";
        this.queue.blockSlot(active.id, reason);
        this.queue.recordEvent(
          "lock_verification_failed",
          { reason, snapshot },
          {
            sessionId: active.id,
            generation: active.generation,
            repositoryId: active.repositoryId,
            prNumber: active.prNumber,
            now,
          },
        );
        result.blocked = true;
        result.blockedReason = reason;
        result.failure = reason;
        return result;
      }
      const heartbeatOk = heartbeatPreviewSessionLock({
        stateRoot: this.stateRoot,
        session: active,
        ttlMs: this.hostLockTtlMs,
        now: () => now,
      });
      if (!heartbeatOk) {
        const reason = "Heartbeat kunci host gagal";
        this.queue.blockSlot(active.id, reason);
        result.blocked = true;
        result.blockedReason = reason;
        result.failure = reason;
        return result;
      }
      if (active.kind === "nightly") return result;
      if (active.status === "stopping" || active.status === "cleaning") {
        const stopped = await this.executeStop(active, now);
        result.stopped = stopped.session;
        result.blocked = this.queue.isSlotBlocked();
        result.blockedReason = this.queue.slotBlockReason();
        if (!stopped.ok) result.failure = stopped.error;
        return result;
      }
      const stopReason = this.determineStopReason(active, now);
      if (stopReason !== null) {
        const stopping = this.queue.beginSessionStop({
          sessionId: active.id,
          generation: active.generation,
          reason: stopReason,
          now,
        });
        const stopped = await this.executeStop(stopping, now);
        result.stopped = stopped.session;
        result.blocked = this.queue.isSlotBlocked();
        result.blockedReason = this.queue.slotBlockReason();
        if (!stopped.ok) result.failure = stopped.error;
        return result;
      }
      return result;
    }
    const candidate = this.queue.dequeueReservationCandidate();
    if (!candidate) return result;
    const started = await this.startReservedSession(candidate.session, now);
    result.started = started.session;
    result.permissionDenied = started.permissionDenied;
    result.lockBusy = started.lockBusy;
    result.failure = started.error;
    result.blocked = this.queue.isSlotBlocked();
    result.blockedReason = this.queue.slotBlockReason();
    result.active = this.queue.getActiveSession();
    result.waitingNightly = this.queue.waitingNightlyReservations().length;
    result.queuedPreviews = this.queue
      .listSubscriptions()
      .filter(
        (subscription) =>
          subscription.active &&
          subscription.activeSessionId === null &&
          subscription.candidateState === "ci_passed",
      ).length;
    return result;
  }

  private determineStopReason(session: PreviewSession, now: Date): StopReason | null {
    if (session.stopReason !== null) return session.stopReason;
    if (session.status === "reserved" || session.status === "provisioning") {
      return "restart_reconcile";
    }
    if (session.kind === "nightly") return null;
    if (session.prNumber === null) return "stop";
    const subscription = this.queue.getSubscription(session.repositoryId, session.prNumber);
    if (!subscription || !subscription.active) return "stop";
    if (subscription.expiresAt !== null && Date.parse(subscription.expiresAt) <= now.getTime()) {
      return "expired";
    }
    const lastActivity = this.effectiveLastActivity(subscription, session);
    if (now.getTime() - Date.parse(lastActivity) >= this.contract.idleTimeoutMs) {
      return "idle";
    }
    if (subscription.headSha !== session.candidateSha) {
      if (
        subscription.candidateState === "ci_passed" &&
        (!subscription.isFork ||
          this.queue.hasForkApproval(
            subscription.repositoryId,
            subscription.prNumber,
            subscription.headSha,
          ))
      ) {
        return "upgrade";
      }
      return null;
    }
    if (this.queue.waitingNightlyReservations().length > 0) return "nightly_preempt";
    const takeover = this.findValidTakeoverFor(session, now);
    if (takeover !== null) return "takeover";
    return null;
  }

  private provisioningStopReason(
    sessionId: number,
    generation: number,
    now: Date,
  ): StopReason | null {
    const session = this.queue.getSession(sessionId);
    if (!session || session.generation !== generation) return "stop";
    if (session.stopReason !== null) return session.stopReason;
    if (session.kind !== "preview") return null;
    if (this.queue.waitingNightlyReservations().length > 0) return "nightly_preempt";
    if (session.prNumber === null) return "stop";
    const subscription = this.queue.getSubscription(session.repositoryId, session.prNumber);
    if (!subscription || !subscription.active) return "stop";
    if (subscription.expiresAt !== null && Date.parse(subscription.expiresAt) <= now.getTime()) {
      return "expired";
    }
    if (this.findValidTakeoverFor(session, now) !== null) return "takeover";
    if (subscription.headSha !== session.candidateSha) {
      if (
        subscription.candidateState === "ci_passed" &&
        (!subscription.isFork ||
          this.queue.hasForkApproval(
            subscription.repositoryId,
            subscription.prNumber,
            subscription.headSha,
          ))
      ) {
        return "upgrade";
      }
    }
    const lastActivity = this.effectiveLastActivity(subscription, session);
    if (now.getTime() - Date.parse(lastActivity) >= this.contract.idleTimeoutMs) {
      return "idle";
    }
    return null;
  }

  private effectiveLastActivity(
    subscription: PreviewSubscription,
    session: PreviewSession,
  ): string {
    const candidates = [
      subscription.lastActivityAt,
      session.lastActivityAt ?? session.readyAt ?? session.createdAt,
    ];
    const streamLatest = this.queue.maxStreamSeenAt(session.id, session.generation);
    if (streamLatest !== null) candidates.push(streamLatest);
    let latest = candidates[0] ?? new Date(0).toISOString();
    for (const candidate of candidates) {
      if (Date.parse(candidate) > Date.parse(latest)) latest = candidate;
    }
    return latest;
  }

  private findValidTakeoverFor(session: PreviewSession, now: Date): TakeoverRequest | null {
    for (const takeover of this.queue.pendingTakeovers()) {
      if (
        takeover.replacedSessionId !== session.id ||
        takeover.replacedSessionGeneration !== session.generation
      ) {
        continue;
      }
      const subscription = this.queue.getSubscription(takeover.repositoryId, takeover.prNumber);
      if (!subscription || !subscription.active || subscription.headSha !== takeover.targetSha) {
        continue;
      }
      if (subscription.candidateState !== "ci_passed") continue;
      if (
        subscription.isFork &&
        !this.queue.hasForkApproval(
          subscription.repositoryId,
          subscription.prNumber,
          subscription.headSha,
        )
      ) {
        continue;
      }
      if (subscription.expiresAt !== null && Date.parse(subscription.expiresAt) <= now.getTime()) {
        continue;
      }
      return takeover;
    }
    return null;
  }

  private async executeStop(
    session: PreviewSession,
    now: Date,
  ): Promise<{ ok: boolean; session: PreviewSession; error: string | null }> {
    if (session.kind === "nightly") {
      return {
        ok: false,
        session,
        error: "Sesi nightly hanya dibersihkan melalui finalizer broker",
      };
    }
    const lock = readPreviewHostLock(this.stateRoot);
    if (!previewLockMatchesSession(lock, session)) {
      const reason = "Kunci host hilang sebelum cleanup";
      this.queue.completeSessionCleanup({
        sessionId: session.id,
        generation: session.generation,
        ok: false,
        residue: [reason],
        now,
      });
      this.queue.blockSlot(session.id, reason);
      const updated = this.queue.getSession(session.id) ?? session;
      return { ok: false, session: updated, error: reason };
    }
    const handle = attachHostLockFile(this.stateRoot, session);
    let stopResult: PreviewStopResult;
    try {
      stopResult = await withTimeout(
        this.runtime.stop({ session, contract: this.contract, hostLock: handle }),
        this.contract.cleanupTimeoutMs,
        "Cleanup preview",
      );
    } catch (error) {
      stopResult = {
        ok: false,
        verifiedEmpty: false,
        residue: [errorMessage(error)],
        protectedIntact: false,
      };
    }
    const proof = validatePreviewStopProof(stopResult);
    const completed = this.queue.completeSessionCleanup({
      sessionId: session.id,
      generation: session.generation,
      ok: proof.ok,
      residue: proof.ok ? [] : proof.errors,
      now,
    });
    if (proof.ok) {
      releasePreviewSessionLock(this.stateRoot, session);
      if (
        this.cacheRoot !== undefined &&
        session.prNumber !== null &&
        (session.stopReason === "closed" || session.stopReason === "merged")
      ) {
        try {
          dropPreviewPrivateCacheIndex(this.cacheRoot, {
            repositoryId: session.repositoryId,
            pullNumber: session.prNumber,
          });
          this.queue.recordEvent(
            "preview_private_cache_dropped",
            { reason: session.stopReason },
            {
              sessionId: session.id,
              generation: session.generation,
              repositoryId: session.repositoryId,
              prNumber: session.prNumber,
              now,
            },
          );
        } catch (error) {
          this.queue.recordEvent(
            "preview_private_cache_cleanup_failed",
            { reason: session.stopReason, error: errorMessage(error) },
            {
              sessionId: session.id,
              generation: session.generation,
              repositoryId: session.repositoryId,
              prNumber: session.prNumber,
              now,
            },
          );
        }
      }
      return { ok: true, session: completed, error: null };
    }
    return { ok: false, session: completed, error: proof.errors.join("; ") };
  }

  private async startReservedSession(
    session: PreviewSession,
    now: Date,
  ): Promise<{
    session: PreviewSession;
    permissionDenied: boolean;
    lockBusy: boolean;
    error: string | null;
  }> {
    const isTakeover = session.owner.endsWith(":takeover");
    if (session.kind === "preview" && session.prNumber !== null) {
      const allowed = await this.authorizeActor({
        repositoryId: session.repositoryId,
        prNumber: session.prNumber,
        actorId: session.actorId ?? 0,
        actorLogin: session.actorLogin ?? "",
        requirement: isTakeover ? "maintain" : "manage",
      });
      if (!allowed) {
        if (isTakeover) {
          this.queue.cancelTakeoverForSubscription(session.repositoryId, session.prNumber, now);
          this.queue.abortReservedSession({
            sessionId: session.id,
            generation: session.generation,
            reason: "stop",
            now,
          });
          this.queue.notifyComment(session.repositoryId, session.prNumber, now);
        } else {
          this.queue.abortReservedSession({
            sessionId: session.id,
            generation: session.generation,
            reason: "stop",
            now,
          });
          this.queue.stopPreview({
            repositoryId: session.repositoryId,
            prNumber: session.prNumber,
            reason: "stop",
            now,
          });
        }
        return {
          session,
          permissionDenied: true,
          lockBusy: false,
          error: "Izin aktor tidak lagi berlaku",
        };
      }
    }
    let handle: HostLockHandle;
    try {
      handle = acquirePreviewSessionLock({
        stateRoot: this.stateRoot,
        session,
        ttlMs: this.hostLockTtlMs,
        now,
      });
    } catch (error) {
      const aborted = this.queue.abortReservedSession({
        sessionId: session.id,
        generation: session.generation,
        reason: "start_failed",
        now,
      });
      return {
        session: aborted,
        permissionDenied: false,
        lockBusy: true,
        error: errorMessage(error),
      };
    }
    if (session.kind === "nightly") {
      return { session, permissionDenied: false, lockBusy: false, error: null };
    }
    const provisioning = this.queue.markSessionProvisioning({
      sessionId: session.id,
      generation: session.generation,
      now,
    });
    if (session.prNumber !== null) {
      this.queue.enqueueDeploymentEvent({
        dedupeKey: `deployment:create:${String(session.id)}:${String(session.generation)}`,
        repositoryId: session.repositoryId,
        prNumber: session.prNumber,
        payload: {
          action: "create",
          sessionId: session.id,
          generation: session.generation,
          ref: session.candidateSha,
          environment: previewEnvironmentName(this.contract, session.prNumber),
          autoMerge: false,
          transient: true,
          production: false,
        },
        now,
      });
    }
    const controller = new AbortController();
    const cancellation: { reason: StopReason | null } = { reason: null };
    const cancellationTimer = setInterval(() => {
      if (cancellation.reason !== null) return;
      const reason = this.provisioningStopReason(
        provisioning.id,
        provisioning.generation,
        this.now(),
      );
      if (reason !== null) {
        cancellation.reason = reason;
        controller.abort(new Error(`Provisioning preview dibatalkan: ${reason}`));
      }
    }, 100);
    cancellationTimer.unref();
    let startResult: PreviewStartResult;
    try {
      startResult = await withTimeout(
        this.runtime.start({
          session: provisioning,
          contract: this.contract,
          hostLock: handle,
          signal: controller.signal,
        }),
        this.contract.buildTimeoutMs + this.contract.startupTimeoutMs,
        "Provisioning preview",
      );
    } catch (error) {
      controller.abort(error);
      startResult = {
        ok: false,
        platformHealthy: false,
        ppidHealthy: false,
        ingressIdentityVerified: false,
        failureReason: errorMessage(error),
        residue: [],
      };
    } finally {
      clearInterval(cancellationTimer);
    }
    const proof = validatePreviewStartProof(startResult);
    const latestStopReason = this.queue.getSession(provisioning.id)?.stopReason ?? null;
    const failedStopReason: StopReason = latestStopReason ?? "start_failed";
    const stopReason: StopReason | null =
      cancellation.reason ?? (proof.ok ? null : failedStopReason);
    if (!proof.ok || stopReason !== null) {
      const reason: StopReason = stopReason ?? "start_failed";
      const errors = proof.ok ? [`Provisioning preview dihentikan: ${reason}`] : proof.errors;
      const stopping = this.queue.beginSessionStop({
        sessionId: provisioning.id,
        generation: provisioning.generation,
        reason,
        now,
      });
      const failedSession = this.queue.transitionSession({
        sessionId: stopping.id,
        generation: stopping.generation,
        from: ["stopping"],
        to: "stopping",
        fields: { failureReason: errors.join("; "), runUrl: startResult.runUrl ?? null },
        now,
      });
      const stopped = await this.executeStop(failedSession, now);
      return {
        session: stopped.session,
        permissionDenied: false,
        lockBusy: false,
        error: errors.join("; "),
      };
    }
    let ready: PreviewSession;
    try {
      if (session.prNumber !== null) {
        const platformHostname = previewPlatformHostname(this.contract, session.prNumber);
        const ppidHostname = previewPpidHostname(this.contract, session.prNumber);
        ready = this.queue.markSessionReady({
          sessionId: provisioning.id,
          generation: provisioning.generation,
          deploymentId: startResult.deploymentId ?? null,
          environment: previewEnvironmentName(this.contract, session.prNumber),
          platformHostname,
          ppidHostname,
          sessionTtlMs: this.contract.sessionTtlMs,
          maxSessionTtlMs: this.contract.maxSessionTtlMs,
          now,
        });
        this.queue.activateRoutes(
          ready.id,
          ready.generation,
          [
            {
              hostname: platformHostname,
              service: "platform",
              target: startResult.platformTarget ?? "",
            },
            {
              hostname: ppidHostname,
              service: "ppid-gateway",
              target: startResult.ppidTarget ?? "",
            },
          ],
          now,
        );
        this.queue.enqueueDeploymentEvent({
          dedupeKey: `deployment:success:${String(ready.id)}:${String(ready.generation)}`,
          repositoryId: ready.repositoryId,
          prNumber: ready.prNumber ?? 0,
          payload: {
            action: "status",
            sessionId: ready.id,
            generation: ready.generation,
            deploymentId: startResult.deploymentId ?? null,
            state: "success",
            environment: ready.environment,
            environmentUrl: previewPlatformOrigin(this.contract, ready.prNumber ?? 0),
            ref: ready.candidateSha,
          },
          now,
        });
        this.queue.notifyComment(ready.repositoryId, ready.prNumber ?? 0, now);
      } else {
        ready = this.queue.markSessionReady({
          sessionId: provisioning.id,
          generation: provisioning.generation,
          deploymentId: null,
          sessionTtlMs: this.contract.sessionTtlMs,
          maxSessionTtlMs: this.contract.maxSessionTtlMs,
          now,
        });
      }
    } catch (error) {
      const reason: StopReason = isStaleGeneration(error) ? "upgrade" : "start_failed";
      const stopping = this.queue.beginSessionStop({
        sessionId: provisioning.id,
        generation: provisioning.generation,
        reason,
        now,
      });
      const stopped = await this.executeStop(stopping, now);
      return {
        session: stopped.session,
        permissionDenied: false,
        lockBusy: false,
        error: errorMessage(error),
      };
    }
    return { session: ready, permissionDenied: false, lockBusy: false, error: null };
  }

  async retryBlockedCleanup(): Promise<PreviewReconcileResult> {
    const now = this.now();
    if (!this.queue.isSlotBlocked()) {
      return {
        ok: false,
        blocked: false,
        blockedReason: null,
        session: null,
        errors: ["Slot tidak diblokir"],
      };
    }
    const nightlyOwner = this.queue.getActiveNightlyOwner();
    if (nightlyOwner) {
      return {
        ok: false,
        blocked: true,
        blockedReason: this.queue.slotBlockReason(),
        session: nightlyOwner.session,
        errors: ["Cleanup nightly dilakukan melalui finalizer broker"],
      };
    }
    const failed = [...this.queue.listSessions()]
      .reverse()
      .find((session) => session.status === "failed");
    if (!failed) {
      return {
        ok: false,
        blocked: true,
        blockedReason: this.queue.slotBlockReason(),
        session: null,
        errors: ["Sesi gagal untuk cleanup ulang tidak ditemukan"],
      };
    }
    if (failed.kind === "nightly") {
      return {
        ok: false,
        blocked: true,
        blockedReason: this.queue.slotBlockReason(),
        session: failed,
        errors: ["Cleanup nightly dilakukan melalui finalizer broker"],
      };
    }
    const retrying = this.queue.markSessionCleanupFailedRetry(failed.id, now);
    const snapshot = readPreviewHostLock(this.stateRoot);
    if (!previewLockMatchesSession(snapshot, retrying)) {
      try {
        acquirePreviewSessionLock({
          stateRoot: this.stateRoot,
          session: retrying,
          ttlMs: this.hostLockTtlMs,
          now,
        });
      } catch (error) {
        const reason = errorMessage(error);
        this.queue.blockSlot(failed.id, reason);
        return {
          ok: false,
          blocked: true,
          blockedReason: reason,
          session: retrying,
          errors: [reason],
        };
      }
    }
    const stopped = await this.executeStop(retrying, now);
    return {
      ok: stopped.ok,
      blocked: this.queue.isSlotBlocked(),
      blockedReason: this.queue.slotBlockReason(),
      session: stopped.session,
      errors: stopped.error === null ? [] : [stopped.error],
    };
  }

  async reconcileAfterRestart(): Promise<PreviewReconcileResult> {
    const now = this.now();
    const errors: string[] = [];
    const routes = this.queue.listRoutes().filter((route) => route.state === "active");
    const sessionIds = new Set(routes.map((route) => route.sessionId));
    for (const sessionId of sessionIds) {
      this.queue.revokeSessionRoutes(sessionId, now, 410);
    }
    const nightlyOwner = this.queue.getActiveNightlyOwner();
    if (nightlyOwner) {
      const blocked = this.queue.isSlotBlocked();
      const blockedReason = this.queue.slotBlockReason();
      return {
        ok: !blocked,
        blocked,
        blockedReason,
        session: nightlyOwner.session,
        errors: blocked ? [blockedReason ?? "Slot diblokir"] : [],
      };
    }
    const active = this.queue.getActiveSession();
    let inspection: PreviewHostInspection;
    try {
      inspection = await withTimeout(
        this.runtime.inspect({ contract: this.contract, stateRoot: this.stateRoot }),
        this.contract.cleanupTimeoutMs,
        "Inspeksi host preview",
      );
    } catch (error) {
      inspection = {
        empty: false,
        residualResources: [],
        liveProcesses: [],
        errors: [errorMessage(error)],
      };
    }
    const snapshot = readPreviewHostLock(this.stateRoot);
    if (!active) {
      const lockActive = previewHostLockActive(snapshot, now);
      if (
        lockActive ||
        !inspection.empty ||
        inspection.residualResources.length > 0 ||
        inspection.liveProcesses.length > 0 ||
        inspection.errors.length > 0
      ) {
        const reason = "Residu atau kunci host tersisa setelah restart";
        this.queue.blockSlot(null, reason);
        errors.push(reason);
        return { ok: false, blocked: true, blockedReason: reason, session: null, errors };
      }
      if (!this.queue.isSlotBlocked()) {
        return { ok: true, blocked: false, blockedReason: null, session: null, errors: [] };
      }
      return {
        ok: false,
        blocked: true,
        blockedReason: this.queue.slotBlockReason(),
        session: null,
        errors: ["Slot masih diblokir sampai cleanup terverifikasi"],
      };
    }
    const stopping =
      active.status === "stopping" || active.status === "cleaning"
        ? active
        : this.queue.beginSessionStop({
            sessionId: active.id,
            generation: active.generation,
            reason: "restart_reconcile",
            now,
          });
    if (!previewLockMatchesSession(snapshot, stopping)) {
      const reason = "Kunci host tidak cocok dengan sesi setelah restart";
      this.queue.blockSlot(stopping.id, reason);
      return {
        ok: false,
        blocked: true,
        blockedReason: reason,
        session: stopping,
        errors: [reason],
      };
    }
    const heartbeatOk = heartbeatPreviewSessionLock({
      stateRoot: this.stateRoot,
      session: stopping,
      ttlMs: this.hostLockTtlMs,
      now: () => now,
    });
    if (!heartbeatOk) {
      const reason = "Heartbeat kunci host gagal saat rekonsiliasi";
      this.queue.blockSlot(stopping.id, reason);
      return {
        ok: false,
        blocked: true,
        blockedReason: reason,
        session: stopping,
        errors: [reason],
      };
    }
    const stopped = await this.executeStop(stopping, now);
    return {
      ok: stopped.ok,
      blocked: this.queue.isSlotBlocked(),
      blockedReason: this.queue.slotBlockReason(),
      session: stopped.session,
      errors: stopped.error === null ? [] : [stopped.error],
    };
  }
}
