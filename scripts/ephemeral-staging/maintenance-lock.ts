import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { isRecord, safeJoin } from "./util.ts";

export const MAINTENANCE_RUN_KEY_PREFIX = "maintenance:";
export const MAINTENANCE_OWNER_PREFIX = "decommission:";

export type MaintenancePhase = "exclusive";

export interface MaintenanceState {
  active: boolean;
  phase: MaintenancePhase | null;
  owner: string | null;
  runKey: string | null;
  installationId: string | null;
  expiresAt: string | null;
  reason: string | null;
}

export function maintenanceMarkerFile(stateRoot: string): string {
  return safeJoin(stateRoot, "maintenance.json");
}

function readJsonSafe(file: string): unknown {
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function readMarker(stateRoot: string): {
  record: Record<string, unknown>;
  corrupt: boolean;
} | null {
  const file = maintenanceMarkerFile(stateRoot);
  if (!existsSync(file)) return null;
  const raw = readJsonSafe(file);
  if (!isRecord(raw)) return { record: {}, corrupt: true };
  return { record: raw, corrupt: false };
}

function readHostLockRecord(stateRoot: string): Record<string, unknown> | null {
  const file = path.join(stateRoot, "host.lock");
  const raw = readJsonSafe(file);
  return isRecord(raw) ? raw : null;
}

function isMaintenanceIdentity(runKey: string, owner: string): boolean {
  return (
    runKey.startsWith(MAINTENANCE_RUN_KEY_PREFIX) || owner.startsWith(MAINTENANCE_OWNER_PREFIX)
  );
}

export function readMaintenanceState(stateRoot: string, now: Date = new Date()): MaintenanceState {
  const inactive: MaintenanceState = {
    active: false,
    phase: null,
    owner: null,
    runKey: null,
    installationId: null,
    expiresAt: null,
    reason: null,
  };
  const marker = readMarker(stateRoot);
  if (marker) {
    if (marker.corrupt) {
      return {
        ...inactive,
        active: true,
        phase: "exclusive",
        reason: "Penanda pemeliharaan rusak; admission dibekukan sampai diperbaiki",
      };
    }
    const phaseRaw = marker.record["phase"];
    if (phaseRaw !== "released") {
      const installationId =
        typeof marker.record["installationId"] === "string"
          ? marker.record["installationId"]
          : null;
      const owner = typeof marker.record["owner"] === "string" ? marker.record["owner"] : null;
      const runKey = typeof marker.record["runKey"] === "string" ? marker.record["runKey"] : null;
      const expiresAt =
        typeof marker.record["expiresAt"] === "string" ? marker.record["expiresAt"] : null;
      return {
        active: true,
        phase: "exclusive",
        owner,
        runKey,
        installationId,
        expiresAt,
        reason: `Pemeliharaan proyek aktif (${installationId ?? "tidak diketahui"})`,
      };
    }
  }
  const lock = readHostLockRecord(stateRoot);
  if (lock) {
    const runKey = typeof lock["runKey"] === "string" ? lock["runKey"] : "";
    const owner = typeof lock["owner"] === "string" ? lock["owner"] : "";
    if (isMaintenanceIdentity(runKey, owner)) {
      const installationId = runKey.startsWith(MAINTENANCE_RUN_KEY_PREFIX)
        ? runKey.slice(MAINTENANCE_RUN_KEY_PREFIX.length)
        : owner.startsWith(MAINTENANCE_OWNER_PREFIX)
          ? owner.slice(MAINTENANCE_OWNER_PREFIX.length)
          : null;
      const expiresAt = typeof lock["expiresAt"] === "string" ? lock["expiresAt"] : null;
      void now;
      return {
        active: true,
        phase: "exclusive",
        owner: owner || null,
        runKey: runKey || null,
        installationId,
        expiresAt,
        reason: `Lock host dipegang pemeliharaan ${installationId ?? (owner.length > 0 ? owner : "tidak diketahui")}`,
      };
    }
  }
  return inactive;
}

export function assertMaintenanceAllowsAdmission(
  stateRoot: string,
  now: Date = new Date(),
  operation = "admission",
): void {
  const state = readMaintenanceState(stateRoot, now);
  if (!state.active) return;
  throw new Error(`${operation} ditolak: ${state.reason ?? "host sedang dalam pemeliharaan"}`);
}
