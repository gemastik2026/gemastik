import {
  Usage,
  type Model,
  type ModelProvider,
  type ModelRequest,
  type ModelResponse,
  type ResponseStreamEvent,
} from "@openai/agents";

export type ScriptedStep =
  | { kind: "text"; text: string }
  | { kind: "tool_call"; tool: string; arguments: Record<string, unknown> };

function outputItemsFor(step: ScriptedStep, callIndex: number): ModelResponse["output"] {
  if (step.kind === "text") {
    return [
      {
        type: "message",
        role: "assistant",
        status: "completed",
        content: [{ type: "output_text", text: step.text }],
      },
    ] as unknown as ModelResponse["output"];
  }
  return [
    {
      type: "function_call",
      id: `scripted-item-${String(callIndex)}`,
      callId: `scripted-call-${String(callIndex)}`,
      name: step.tool,
      arguments: JSON.stringify(step.arguments),
      status: "completed",
    },
  ] as unknown as ModelResponse["output"];
}

export class ScriptedModel implements Model {
  readonly name = "scripted";
  readonly requests: ModelRequest[] = [];
  private readonly script: ScriptedStep[];
  private cursor = 0;

  constructor(script: ScriptedStep[]) {
    this.script = [...script];
  }

  getResponse(request: ModelRequest): Promise<ModelResponse> {
    this.requests.push(request);
    const step = this.script.at(this.cursor);
    if (!step) {
      throw new Error(`ScriptedModel: script exhausted after ${String(this.cursor)} model call(s)`);
    }
    this.cursor += 1;
    return Promise.resolve({
      usage: new Usage(),
      output: outputItemsFor(step, this.cursor),
    });
  }

  async *getStreamedResponse(request: ModelRequest): AsyncIterable<ResponseStreamEvent> {
    const response = await this.getResponse(request);
    yield {
      type: "response_done",
      response: {
        id: `scripted-response-${String(this.cursor)}`,
        usage: {
          inputTokens: 0,
          outputTokens: 0,
          totalTokens: 0,
        },
        output: response.output,
      },
    } as unknown as ResponseStreamEvent;
  }
}

export class ScriptedModelProvider implements ModelProvider {
  constructor(private readonly model: ScriptedModel) {}

  getModel(_modelName?: string): Promise<Model> | Model {
    return this.model;
  }
}
