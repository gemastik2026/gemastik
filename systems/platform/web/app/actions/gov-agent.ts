"use server";

import { processTurn as processTurnRuntime } from "@/lib/gov-agent";
import type { CitizenTurnResult, RuntimeState } from "@/lib/runtime/types";

export async function processTurn(
  message: string,
  state: RuntimeState = "discovering",
  context?: {
    ticketNumber?: string;
    nik?: string;
    collectedFields?: Record<string, unknown>;
  },
): Promise<CitizenTurnResult> {
  return processTurnRuntime(message, state, context);
}
