import { describe, expect, it } from "vitest";
import { mapSdkStreamEvent } from "@/lib/gov-agent/stream-mapper";
import type { StreamEvent } from "@/lib/gov-agent/contracts";

describe("mapSdkStreamEvent", () => {
  it("maps chat-completions text deltas to token events", () => {
    const events = mapSdkStreamEvent({
      type: "raw_model_stream_event",
      data: { type: "output_text_delta", delta: "Halo" },
    } as never);
    expect(events).toEqual([{ version: 1, type: "token", delta: "Halo" }]);
  });

  it("also tolerates responses-style text deltas", () => {
    const events = mapSdkStreamEvent({
      type: "raw_model_stream_event",
      data: { type: "response.output_text.delta", delta: "Halo" },
    } as never);
    expect(events).toEqual([{ version: 1, type: "token", delta: "Halo" }]);
  });

  it("maps tool_call items to tool_status started", () => {
    const events = mapSdkStreamEvent({
      type: "run_item_stream_event",
      name: "tool_called",
      item: { type: "tool_call_item", rawItem: { name: "ppid_lookup_status" } },
    } as never);
    expect(events).toEqual([
      { version: 1, type: "tool_status", tool: "ppid_lookup_status", status: "started" },
    ]);
  });

  it("sanitizes qualified MCP names before emitting public tool status", () => {
    const events = mapSdkStreamEvent({
      type: "run_item_stream_event",
      name: "tool_called",
      item: { type: "tool_call_item", rawItem: { name: "ppid/ppid.lookup_status" } },
    } as never);

    expect(events).toEqual([
      { version: 1, type: "tool_status", tool: "ppid_ppid_lookup_status", status: "started" },
    ]);
  });

  it("maps tool_call_output items to tool_status succeeded", () => {
    const events = mapSdkStreamEvent({
      type: "run_item_stream_event",
      name: "tool_output",
      item: { type: "tool_call_output_item", rawItem: { name: "knowledge_search" } },
    } as never);
    expect(events).toEqual([
      { version: 1, type: "tool_status", tool: "knowledge_search", status: "succeeded" },
    ]);
  });

  it("keeps the private annotated resource alias on the canonical public status name", () => {
    const started = mapSdkStreamEvent({
      type: "run_item_stream_event",
      name: "tool_called",
      item: { type: "tool_call_item", rawItem: { name: "read_skill_annotated_resource" } },
    } as never);
    const succeeded = mapSdkStreamEvent({
      type: "run_item_stream_event",
      name: "tool_output",
      item: { type: "tool_call_output_item", rawItem: { name: "read_skill_annotated_resource" } },
    } as never);

    expect(started).toEqual([
      { version: 1, type: "tool_status", tool: "read_skill_resource", status: "started" },
    ]);
    expect(succeeded).toEqual([
      { version: 1, type: "tool_status", tool: "read_skill_resource", status: "succeeded" },
    ]);
  });

  it("skips bound submission tools (owned by the turn runner) and unrelated events", () => {
    expect(
      mapSdkStreamEvent({
        type: "run_item_stream_event",
        name: "tool_called",
        item: { type: "tool_call_item", rawItem: { name: "submit_ppid_submit_request" } },
      } as never, { submitToolNames: new Set(["submit_ppid_submit_request"]) }),
    ).toEqual([]);
    expect(
      mapSdkStreamEvent({ type: "agent_updated_stream_event", agent: { name: "x" } } as never),
    ).toEqual([]);
    expect(
      mapSdkStreamEvent({
        type: "raw_model_stream_event",
        data: { type: "something_else" },
      } as never),
    ).toEqual([]);
  });
});
