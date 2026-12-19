import { createContext, useContext } from "react";
import type { DashboardStats } from "@/types/api";

export interface QueueSummaryContextValue {
  summary: DashboardStats | null;
  loading: boolean;
  error: string | null;
  refresh: () => void;
  clear: () => void;
}

export const QueueSummaryContext = createContext<QueueSummaryContextValue | null>(null);

export function useQueueSummaryOptional(): QueueSummaryContextValue | null {
  return useContext(QueueSummaryContext);
}
