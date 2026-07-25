import type { AgentDraft } from "@/lib/agents/types";

export type DocumentPolicyMappingCheck = {
  toolId: string;
  operation: string;
  valid: boolean;
  errors: string[];
};

export type PublishCheckCode =
  | "IDENTITY_COMPLETE"
  | "ACTIVE_SKILL"
  | "FIELD_RULES"
  | "REQUIRED_KNOWLEDGE_READY"
  | "REQUIRED_TOOLS_READY"
  | "MCP_HEALTHY"
  | "REQUIRED_SCENARIOS_PASSED"
  | "DOCUMENT_POLICY_MAPPINGS";

export type PublishCheck = {
  code: PublishCheckCode;
  passed: boolean;
  message: string;
  objectIds: string[];
};

export type PublishCheckContext = {
  agent: AgentDraft & { updatedAt: string };
  knowledgeSources: Array<{
    id: string;
    active: boolean;
    status: "pending" | "processing" | "ready" | "failed";
    activeRevisionId: string | null;
  }>;
  tools: Array<{
    id: string;
    connectionId: string;
    active: boolean;
    discoveryRevision: number;
  }>;
  connections: Array<{
    id: string;
    status: "unknown" | "healthy" | "unhealthy";
    discoveryRevision: number;
  }>;
  scenarioRuns: Array<{
    scenarioId: string;
    lastRunId: string | null;
    runId: string | null;
    status: "passed" | "failed" | "unknown" | "confirmation_required" | null;
    target: "draft" | "active_version" | null;
    createdAt: string | null;
  }>;
  documentPolicyMappings: DocumentPolicyMappingCheck[];
};

export type PublishCheckResult = {
  checks: PublishCheck[];
  canPublish: boolean;
};

export type VersionDiffRow = {
  path: string;
  before: unknown;
  after: unknown;
};

export type PublishedVersion = {
  id: string;
  number: number;
  snapshot: unknown;
  publisherId: string;
  publisherName: string;
  publishedAt: string;
  active: boolean;
};

export type PublicationAgentSummary = {
  id: string;
  name: string;
};

export type PublicationState = {
  agent: PublishCheckContext["agent"];
  agents: PublicationAgentSummary[];
  checks: PublishCheck[];
  canPublish: boolean;
  versions: PublishedVersion[];
  activeVersionId: string | null;
};

export type PublishBlocked = Error & {
  code: "PUBLISH_BLOCKED";
  checks: PublishCheck[];
};
