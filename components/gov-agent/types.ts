import type { CitizenTurnResult } from "@/lib/runtime/types";

export type GovAgentViewState = {
  isOpen: boolean;
  isTyping: boolean;
  turns: CitizenTurnResult[];
  pendingFieldResponse: string | null;
};
