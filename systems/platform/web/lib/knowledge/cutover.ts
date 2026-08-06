import "server-only";

export const OWNER_SCOPED_CUTOVER_PHASES = [
  "maintenance",
  "preflight",
  "remote-purge",
  "storage-purge",
  "database-purge",
  "schema-applied",
  "clean-verify",
  "synthetic-smoke",
] as const;

export type OwnerScopedCutoverPhase = (typeof OWNER_SCOPED_CUTOVER_PHASES)[number];
export type CutoverMode = "active" | "maintenance";

export type CutoverState = {
  mode: CutoverMode;
  checkpoint: string;
};

export type OwnerScopedCutoverPorts = {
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

export type CutoverResult = {
  completed: OwnerScopedCutoverPhase[];
  state: CutoverState;
};

export class OwnerScopedCutoverError extends Error {
  constructor(
    public readonly code: string,
    public readonly phase: OwnerScopedCutoverPhase,
    cause?: unknown,
  ) {
    const detail = cause instanceof Error ? `:${cause.message}` : "";
    super(`${code}:${phase}${detail}`, { cause });
    this.name = "OwnerScopedCutoverError";
  }
}

type CutoverInput = {
  ports: OwnerScopedCutoverPorts;
  /** Run through this phase, or resume through synthetic smoke when omitted. */
  phase?: OwnerScopedCutoverPhase;
};

const phaseHandlers: Record<OwnerScopedCutoverPhase, keyof OwnerScopedCutoverPorts | null> = {
  maintenance: null,
  preflight: "preflight",
  "remote-purge": "purgeRemote",
  "storage-purge": "purgeStorage",
  "database-purge": "purgeDatabase",
  "schema-applied": "verifySchema",
  "clean-verify": "verifyClean",
  "synthetic-smoke": "syntheticSmoke",
};

function checkpointPhase(checkpoint: string): OwnerScopedCutoverPhase | null {
  if (checkpoint === "owner-scoped-resource-cutover-complete") return "schema-applied";
  return (OWNER_SCOPED_CUTOVER_PHASES as readonly string[]).includes(checkpoint)
    ? checkpoint as OwnerScopedCutoverPhase
    : null;
}

function phaseIndex(phase: OwnerScopedCutoverPhase): number {
  return OWNER_SCOPED_CUTOVER_PHASES.indexOf(phase);
}

function wrapPhaseFailure(error: unknown, phase: OwnerScopedCutoverPhase): OwnerScopedCutoverError {
  if (error instanceof OwnerScopedCutoverError) return error;
  return new OwnerScopedCutoverError("CUTOVER_PHASE_FAILED", phase, error);
}

/**
 * Runs the destructive release checkpoints in order. The state row records
 * the phase being executed, so a failure is resumable by explicitly naming
 * that phase and cannot accidentally activate the application.
 */
export async function runCutover(input: CutoverInput): Promise<CutoverResult> {
  const initial = await input.ports.readState();
  const requestedPhase = input.phase;

  if (!requestedPhase && initial.mode === "active" && initial.checkpoint === "synthetic-smoke") {
    return { completed: [], state: initial };
  }

  if (requestedPhase === "maintenance") {
    await input.ports.setState("maintenance", "maintenance");
    return {
      completed: ["maintenance"],
      state: { mode: "maintenance", checkpoint: "maintenance" },
    };
  }

  const target = requestedPhase ?? "synthetic-smoke";
  const targetIndex = phaseIndex(target);
  const previous = checkpointPhase(initial.checkpoint);
  const previousIndex = previous === null ? 0 : phaseIndex(previous);

  let startIndex: number;
  if (previous === "synthetic-smoke" && initial.mode === "active") {
    throw new Error("OWNER_SCOPED_CUTOVER_ALREADY_ACTIVE");
  } else if (requestedPhase && previous === requestedPhase) {
    // The phase is persisted before its handler runs. An explicitly named
    // retry therefore repeats the failed phase instead of skipping it.
    startIndex = targetIndex;
  } else {
    startIndex = Math.max(1, previousIndex + (previous === null ? 0 : 1));
  }

  if (startIndex > targetIndex) {
    throw new OwnerScopedCutoverError("CUTOVER_PHASE_OUT_OF_ORDER", target);
  }

  const completed: OwnerScopedCutoverPhase[] = [];
  await input.ports.setState("maintenance", "maintenance");
  completed.push("maintenance");

  for (let index = startIndex; index <= targetIndex; index += 1) {
    const phase = OWNER_SCOPED_CUTOVER_PHASES[index];
    if (phase === "maintenance") continue;

    // Persist the boundary before executing a destructive operation. A
    // database response lost after remote deletion is consequently still
    // recoverable without leaving the system active.
    await input.ports.setState("maintenance", phase);
    try {
      const handlerName = phaseHandlers[phase];
      if (!handlerName) continue;
      const handler = input.ports[handlerName] as () => Promise<void>;
      await handler();
      completed.push(phase);
    } catch (error) {
      await input.ports.setState("maintenance", phase).catch(() => undefined);
      throw wrapPhaseFailure(error, phase);
    }

    if (phase === "synthetic-smoke") {
      await input.ports.setState("active", phase);
    }
  }

  const state = target === "synthetic-smoke"
    ? { mode: "active" as const, checkpoint: "synthetic-smoke" }
    : { mode: "maintenance" as const, checkpoint: target };
  return { completed, state };
}

export function assertConfirmedRemoteDeletion(result: "deleted" | "not_found"): void {
  if (result !== "deleted" && result !== "not_found") {
    throw new Error("REMOTE_DELETE_NOT_CONFIRMED");
  }
}

export async function verifyOwnerScopedResources(
  ports: Pick<OwnerScopedCutoverPorts, "readState" | "setState" | "verifySchema" | "verifyClean">,
): Promise<void> {
  try {
    const state = await ports.readState();
    if (state.mode !== "active" || state.checkpoint !== "synthetic-smoke") {
      throw new Error("OWNER_SCOPED_CUTOVER_NOT_ACTIVE");
    }
    await ports.verifySchema();
    await ports.verifyClean();
  } catch (error) {
    await ports.setState("maintenance", "clean-verify").catch(() => undefined);
    throw error;
  }
}
