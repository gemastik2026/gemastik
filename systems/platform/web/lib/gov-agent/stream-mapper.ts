import type { RunStreamEvent } from "@openai/agents";
import type { StreamEvent } from "./contracts";
import { toGovAgentStreamToolName } from "./tool-names";

function toolNameOf(item: unknown): string | null {
  if (!item || typeof item !== "object") return null;
  const rawItem = (item as { rawItem?: unknown }).rawItem;
  if (!rawItem || typeof rawItem !== "object") return null;
  const name = (rawItem as { name?: unknown }).name;
  return typeof name === "string" ? name : null;
}

function isSubmitTool(name: string, submitToolNames?: ReadonlySet<string>): boolean {
  if (submitToolNames) return submitToolNames.has(name);
  return name.startsWith("submit_");
}

export function mapSdkStreamEvent(
  event: RunStreamEvent,
  options: { submitToolNames?: ReadonlySet<string> } = {},
): StreamEvent[] {
  if (event.type === "raw_model_stream_event") {
    const data = event.data as { type?: string; delta?: unknown };
    if (
      (data.type === "output_text_delta" || data.type === "response.output_text.delta") &&
      typeof data.delta === "string" &&
      data.delta.length > 0
    ) {
      return [{ version: 1, type: "token", delta: data.delta }];
    }
    return [];
  }

  if (event.type === "run_item_stream_event") {
    const itemEvent = event as RunStreamEvent & {
      name?: string;
      item?: unknown;
    };
    const name = toolNameOf(itemEvent.item);
    if (!name || isSubmitTool(name, options.submitToolNames)) return [];
    const publicName = toGovAgentStreamToolName(name);
    if (itemEvent.name === "tool_called") {
      return [{ version: 1, type: "tool_status", tool: publicName, status: "started" }];
    }
    if (itemEvent.name === "tool_output") {
      return [{ version: 1, type: "tool_status", tool: publicName, status: "succeeded" }];
    }
  }

  return [];
}
