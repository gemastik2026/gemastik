export type FirecrawlCutoverStore = {
  latestWorkerHeartbeat(): Promise<string | null>;
  listActiveRuns(): Promise<Array<{ id: string; state: string; firecrawlJobId: string | null }>>;
  requeueForCutover(input: {
    runIds: string[];
    availableAt: string;
    failureCode: "FIRECRAWL_CUTOVER_RETRY";
    clearFirecrawlJobId: true;
  }): Promise<number>;
  countCandidates(runIds: string[]): Promise<number>;
  countServingMappings(): Promise<number>;
};

export type CutoverReport = {
  activeRunIds: string[];
  requeued: number;
  candidatesDeleted: number;
  servingMappingsChanged: number;
};

export type CutoverStatus = {
  heartbeat: string | null;
  activeRunCount: number;
  candidatesDeleted: number;
  servingMappingsChanged: number;
};

const ACTIVE_STATES = new Set([
  "claiming",
  "submitted",
  "acquiring",
  "processing",
  "cancelling",
]);

const HEARTBEAT_STALE_SECONDS = 90;

function parseAge(heartbeat: string, now: string): number {
  return (new Date(now).getTime() - new Date(heartbeat).getTime()) / 1000;
}

export async function prepareFirecrawlCutover(
  store: FirecrawlCutoverStore,
  now: string,
): Promise<CutoverReport> {
  const heartbeat = await store.latestWorkerHeartbeat();

  if (heartbeat !== null) {
    const ageSeconds = parseAge(heartbeat, now);
    if (ageSeconds < HEARTBEAT_STALE_SECONDS) {
      throw new Error(
        `Worker heartbeat is ${Math.round(ageSeconds)}s old (must be >${HEARTBEAT_STALE_SECONDS}s stale or absent)`,
      );
    }
  }

  const activeRuns = await store.listActiveRuns();
  const activeRunIds = activeRuns
    .filter((r) => ACTIVE_STATES.has(r.state))
    .map((r) => r.id);

  const candidatesBefore = await store.countCandidates(activeRunIds);
  const servingBefore = await store.countServingMappings();

  const requeued = await store.requeueForCutover({
    runIds: activeRunIds,
    availableAt: now,
    failureCode: "FIRECRAWL_CUTOVER_RETRY",
    clearFirecrawlJobId: true,
  });

  const candidatesAfter = await store.countCandidates(activeRunIds);
  const servingAfter = await store.countServingMappings();

  const candidatesDeleted = candidatesBefore - candidatesAfter;
  const servingMappingsChanged = servingAfter - servingBefore;

  if (candidatesDeleted > 0) {
    throw new Error(
      `Candidate count decreased from ${candidatesBefore} to ${candidatesAfter}`,
    );
  }

  if (servingMappingsChanged !== 0) {
    throw new Error(
      `Serving mapping count changed from ${servingBefore} to ${servingAfter}`,
    );
  }

  return {
    activeRunIds,
    requeued,
    candidatesDeleted: 0,
    servingMappingsChanged: 0,
  };
}

export async function statusFirecrawlCutover(
  store: FirecrawlCutoverStore,
): Promise<CutoverStatus> {
  const heartbeat = await store.latestWorkerHeartbeat();
  const activeRuns = await store.listActiveRuns();
  const candidates = activeRuns.length > 0
    ? await store.countCandidates(activeRuns.map((r) => r.id))
    : 0;
  const servingMappings = await store.countServingMappings();

  return {
    heartbeat,
    activeRunCount: activeRuns.length,
    candidatesDeleted: 0,
    servingMappingsChanged: 0,
  };
}
