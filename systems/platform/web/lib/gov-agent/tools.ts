import { tool } from "@llamaindex/core/tools";
import { z } from "zod";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type JsonCompat = any;

export function createReadOnlyAgentTools(context: {
  retrieve: (query: string) => Promise<{ nodes: Array<{ id: string; content: string; score: number }>; citations: Array<{ sourceId: string; title: string; location: Record<string, unknown> }> }>;
  lookupByTicket: (ticketNumber: string) => Promise<Record<string, unknown>>;
}) {
  return [
    tool({
      name: "knowledge_search",
      description: "Search only published government knowledge in the current server-provided scope.",
      parameters: z.object({ query: z.string().min(1).max(2_000) }).strict(),
      execute: ({ query }) => context.retrieve(query) as Promise<JsonCompat>,
    }),
    tool({
      name: "ppid_lookup_status",
      description: "Read PPID status using a ticket reference already approved by deterministic workflow state.",
      parameters: z.object({ ticketNumber: z.string().min(1).max(120) }).strict(),
      execute: ({ ticketNumber }) => context.lookupByTicket(ticketNumber) as Promise<JsonCompat>,
    }),
  ];
}
