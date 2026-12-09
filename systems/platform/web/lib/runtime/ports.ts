import type { OperationAccessPolicy } from "./access-policy";

export interface RuntimePorts {
  loadPublishedAgent(
    agentId: string,
    institutionId: string,
  ): Promise<{
    id: string;
    name: string;
    versionId: string;
    skills: Array<{ id: string; name: string }>;
    runtimeConfig: Record<string, unknown>;
  }>;

  generateModel(
    systemPrompt: string,
    messages: ReadonlyArray<{ role: string; content: string }>,
  ): Promise<{ role: string; content: string }>;

  retrieveScoped(
    query: string,
    scope: ReadonlyArray<{ kind: string; objectId: string }>,
  ): Promise<
    Array<{ sourceId: string; title: string; content: string; location: Record<string, unknown> }>
  >;

  resolveAccessPolicy(operation: string): Promise<OperationAccessPolicy>;

  callTool(
    toolId: string,
    args: Record<string, unknown>,
    context: { agentId: string; institutionId: string; caseReference: string | null },
  ): Promise<{
    result: unknown;
    citations: Array<{ sourceId: string; title: string; location: Record<string, unknown> }>;
  }>;

  readRuntimeStore<T = unknown>(key: string): Promise<T | null>;

  writeRuntimeStore(key: string, value: unknown): Promise<void>;

  requestConsent(purpose: string, fields: ReadonlyArray<string>): Promise<{ consentId: string }>;

  requestHandoff(reason: string): Promise<void>;

  appendEvent(event: {
    caseReference: string;
    type: string;
    actor: string;
    payload: Record<string, unknown>;
  }): Promise<void>;

  now(): Date;

  generateId(): string;
}
