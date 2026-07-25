import "server-only";

export type ExecutionConfig = {
  model: string;
  knowledgeScopes: string[];
  mcpMappings: Array<{ toolName: string; mutation: boolean }>;
  runtimePolicy: Record<string, unknown>;
  skillManifest: object | null;
  persistConversation: boolean;
};

export type RunEvaluationTurnInput = {
  sessionId: string;
  runId: string;
  caseId: string;
  repetition: number;
  configuration: { kind: "without_skill" | "with_skill"; manifest: object | null };
  prompt: string;
  inputIds: string[];
  seed: number | null;
  history: Array<{ role: string; content: string }>;
  toolResult: object | null;
};

export type RunEvaluationTurnPorts = {
  workflow: { executeTurn: (input: object) => Promise<object> };
  validateManifest: (manifest: object) => Promise<boolean>;
  loadProductionConfig: () => Promise<Omit<ExecutionConfig, "skillManifest" | "persistConversation">>;
};

export async function runEvaluationTurn(
  input: RunEvaluationTurnInput,
  ports: RunEvaluationTurnPorts,
): Promise<object> {
  const prodConfig = await ports.loadProductionConfig();

  const config: ExecutionConfig = {
    ...prodConfig,
    skillManifest: input.configuration.kind === "with_skill" ? input.configuration.manifest : null,
    persistConversation: false,
  };

  const response = await ports.workflow.executeTurn({ ...input, config });
  return response;
}
