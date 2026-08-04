import "server-only";

export const GLOBAL_CUTOVER_PHASES = [
  "maintenance",
  "preflight",
  "remote-purge",
  "storage-purge",
  "database-purge",
  "schema-applied",
  "clean-verify",
  "synthetic-smoke",
] as const;

export type GlobalCutoverPhase = (typeof GLOBAL_CUTOVER_PHASES)[number];
export type CutoverMode = "active" | "maintenance";

export type CutoverState = {
  mode: CutoverMode;
  checkpoint: string;
};

export type GlobalCutoverPorts = {
  readState(): Promise<CutoverState>;
  setState(mode: CutoverMode, checkpoint: string): Promise<void>;
  preflight(): Promise<void>;
  purgeRemote(): Promise<void>;
  purgeStorage(): Promise<void>;
  purgeDatabase(): Promise<void>;
  verifySchema(): Promise<void>;
  verifyClean(): Promise<void>;
  syntheticSmoke(): Promise<void>;
};

export type GlobalCutoverResult = {
  completed: GlobalCutoverPhase[];
  state: CutoverState;
};

export class GlobalCutoverError extends Error {
  constructor(
    public readonly code: string,
    public readonly phase: GlobalCutoverPhase,
    cause?: unknown,
  ) {
    super(`${code}:${phase}`, { cause });
    this.name = "GlobalCutoverError";
  }
}

const phaseHandlers: Record<GlobalCutoverPhase, keyof GlobalCutoverPorts | null> = {
  maintenance: null,
  preflight: "preflight",
  "remote-purge": "purgeRemote",
  "storage-purge": "purgeStorage",
  "database-purge": "purgeDatabase",
  "schema-applied": "verifySchema",
  "clean-verify": "verifyClean",
  "synthetic-smoke": "syntheticSmoke",
};

function checkpointPhase(checkpoint: string): GlobalCutoverPhase | null {
  const value = checkpoint.replace(/^failed:/, "");
  return (GLOBAL_CUTOVER_PHASES as readonly string[]).includes(value)
    ? value as GlobalCutoverPhase
    : null;
}

function phaseIndex(phase: GlobalCutoverPhase): number {
  return GLOBAL_CUTOVER_PHASES.indexOf(phase);
}

/**
 * Runs the irreversible cutover as a resumable state machine. Every failure
 * leaves the database in maintenance mode and records the failed phase; a
 * retry reruns that phase and continues only after it succeeds.
 */
export async function runGlobalKnowledgeCutover(
  ports: GlobalCutoverPorts,
): Promise<GlobalCutoverResult> {
  const initial = await ports.readState();
  const previous = checkpointPhase(initial.checkpoint);
  const completed: GlobalCutoverPhase[] = [];

  if (initial.mode === "active" && previous === "synthetic-smoke") {
    return { completed, state: initial };
  }

  await ports.setState("maintenance", "maintenance");
  completed.push("maintenance");

  const failed = initial.checkpoint.startsWith("failed:");
  const startIndex = previous === "synthetic-smoke"
    ? (failed ? phaseIndex("synthetic-smoke") : 1)
    : previous
      ? Math.max(1, phaseIndex(previous) + (failed ? 0 : 1))
      : 1;

  for (let index = startIndex; index < GLOBAL_CUTOVER_PHASES.length; index += 1) {
    const phase = GLOBAL_CUTOVER_PHASES[index];
    if (phase === "maintenance") continue;
    const handlerName = phaseHandlers[phase];
    if (!handlerName) continue;
    try {
      if (phase === "synthetic-smoke") {
        // Synthetic smoke exercises the live mutation path, which is guarded
        // by the global management-mode check. Open only this checkpoint;
        // any failure below immediately returns the system to maintenance.
        await ports.setState("active", "clean-verify");
      }
      const handler = ports[handlerName] as () => Promise<void>;
      await handler();
      await ports.setState("maintenance", phase);
      completed.push(phase);
    } catch (error) {
      await ports.setState("maintenance", `failed:${phase}`).catch(() => undefined);
      throw error instanceof GlobalCutoverError
        ? error
        : new GlobalCutoverError("CUTOVER_PHASE_FAILED", phase, error);
    }
  }

  await ports.setState("active", "synthetic-smoke");
  return { completed, state: { mode: "active", checkpoint: "synthetic-smoke" } };
}

export function assertConfirmedRemoteDeletion(result: "deleted" | "not_found"): void {
  if (result !== "deleted" && result !== "not_found") {
    throw new Error("REMOTE_DELETE_NOT_CONFIRMED");
  }
}

export async function verifyGlobalKnowledgeCutover(
  ports: Pick<GlobalCutoverPorts, "readState" | "verifySchema" | "verifyClean">,
): Promise<void> {
  const state = await ports.readState();
  if (state.mode !== "active" || state.checkpoint !== "synthetic-smoke") {
    throw new Error("GLOBAL_CUTOVER_NOT_ACTIVE");
  }
  await ports.verifySchema();
  await ports.verifyClean();
}
