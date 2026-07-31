import { describe, expect, it } from "vitest";
import { Agent, run } from "@openai/agents";
import { z } from "zod";
import { tool } from "@openai/agents";
import { ScriptedModel, ScriptedModelProvider } from "@/lib/gov-agent/scripted-model";

describe("ScriptedModel", () => {
  it("plays back a scripted text answer", async () => {
    const agent = new Agent({
      name: "t",
      instructions: "test",
      model: new ScriptedModel([{ kind: "text", text: "Halo dari model." }]),
    });
    const result = await run(agent, "hai");
    expect(result.finalOutput).toBe("Halo dari model.");
  });

  it("plays back a scripted tool call and then the final text", async () => {
    const echo = tool({
      name: "echo_tool",
      description: "echo",
      parameters: z.object({ value: z.string() }),
      execute: async ({ value }) => `echo:${value}`,
    });
    const model = new ScriptedModel([
      { kind: "tool_call", tool: "echo_tool", arguments: { value: "42" } },
      { kind: "text", text: "Selesai." },
    ]);
    const agent = new Agent({ name: "t", instructions: "test", model, tools: [echo] });
    const result = await run(agent, "hai");
    expect(result.finalOutput).toBe("Selesai.");
  });

  it("streams via response.completed events so streamed runs work", async () => {
    const agent = new Agent({
      name: "t",
      instructions: "test",
      model: new ScriptedModel([{ kind: "text", text: " streamed " }]),
    });
    const result = await run(agent, "hai", { stream: true });
    await result.completed;
    expect(result.finalOutput).toBe(" streamed ");
  });

  it("throws a descriptive error when the script is exhausted", async () => {
    const model = new ScriptedModel([]);
    const agent = new Agent({ name: "t", instructions: "test", model });
    await expect(run(agent, "hai")).rejects.toThrow(/script/i);
  });

  it("captures every model call in the requests array", async () => {
    const model = new ScriptedModel([
      { kind: "text", text: "Jawaban pertama." },
    ]);
    const agent = new Agent({ name: "t", instructions: "test", model });

    await run(agent, "hai");

    expect(model.requests).toHaveLength(1);
    expect(model.requests[0].input).toBeDefined();
    expect(model.requests[0].input.length).toBeGreaterThan(0);
  });

  it("accumulates multiple model calls through requests", async () => {
    const model = new ScriptedModel([
      { kind: "tool_call", tool: "echo_tool", arguments: { value: "test" } },
      { kind: "text", text: "Selesai." },
    ]);
    const echo = tool({
      name: "echo_tool",
      description: "echo",
      parameters: z.object({ value: z.string() }),
      execute: async ({ value }) => `echo:${value}`,
    });
    const agent = new Agent({ name: "t", instructions: "test", model, tools: [echo] });

    await run(agent, "hai");

    expect(model.requests.length).toBeGreaterThanOrEqual(2);
  });

  it("ScriptedModelProvider returns the same model for any name", async () => {
    const model = new ScriptedModel([{ kind: "text", text: "x" }]);
    const provider = new ScriptedModelProvider(model);
    expect(await provider.getModel("anything")).toBe(model);
  });
});
