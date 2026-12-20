import type { ResourceOwnerScope, ResourceScope } from "@/lib/resources/scope";
import type {
  ManagementActorContext,
  ResourceOwnerFilter,
  ResourceOwnerSummary,
} from "@/lib/resources/management-context";

export type { ResourceScope, ResourceOwnerScope };
export type { ManagementActorContext, ResourceOwnerFilter, ResourceOwnerSummary };

export type EncryptedCredential = { ciphertext: Buffer; iv: Buffer; tag: Buffer };
export type McpHealth = {
  status: "healthy" | "unhealthy";
  checkedAt: string;
  metadata: Record<string, unknown>;
};
export type McpDiscoveredTool = {
  name: string;
  description: string;
  inputSchema: object;
  capabilityMetadata: Record<string, unknown>;
};
export type McpCallResult = {
  status: "success" | "error" | "unknown";
  result?: unknown | undefined;
  error?: string | undefined;

  validationFeedback?: string | undefined;
  retryable: boolean;
  verificationHint?: string | undefined;
};
export type McpConnectionSecret = {
  id: string;
  ownerScope: ResourceOwnerScope;
  institutionId: string | null;
  endpoint: string;
  referenceAdapter: boolean;
  authType: "none" | "bearer_token";
  encryptedCredential: Buffer | null;
  credentialIv: Buffer | null;
  credentialTag: Buffer | null;
};

export type McpAdminContext = {
  management: ManagementActorContext;
};

export type McpConnectionListItem = {
  id: string;
  name: string;
  endpoint: string;
  authType: "none" | "bearer_token";
  status: "unknown" | "healthy" | "unhealthy";
  discoveryRevision: number;
  lastCheckedAt: string | null;
  publication?:
    | {
        isPublished: boolean;
        publishedRevision: number | null;
        publishedAt: string | null;
        publishedBy: string | null;
        pendingRevision: boolean;
      }
    | undefined;
  counts?:
    | {
        tools: number;
        activeTools: number;
        skills: number;
        activeSkills: number;
      }
    | undefined;
  owner: ResourceOwnerSummary;
};

export type McpConnectionTool = {
  id: string;
  name: string;
  qualifiedName: string;
  description: string;
  inputSchema: unknown;
  capabilityMetadata: unknown;
  discoveryRevision: number;
  active: boolean;
  adminDisabled?: boolean | undefined;
};

export type McpRemoteSkill = {
  id: string;
  uri: string;
  name: string;
  description: string;
  digest: string;
  revision: number;
  is_active: boolean;
  admin_disabled?: boolean | undefined;
  resources?: unknown[] | undefined;
};

export type McpConnectionDetail = {
  connection: McpConnectionListItem & {
    referenceAdapter: boolean;
    credentialStored: boolean;
    healthMetadata: unknown;
    protocolRevision?: string | null | undefined;
    skillsRevision?: number | undefined;
  };
  tools: McpConnectionTool[];
  skills?: McpRemoteSkill[] | undefined;
  toolsPage?:
    | {
        page: number;
        pageSize: number;
        totalItems: number;
        totalPages: number;
      }
    | undefined;
};

export type TransferMode = "direct" | "upload_intent" | "opaque_reference";

export type DeliveryRecord = {
  id: string;
  attachmentId: string;
  operation: string;
  publishedVersionId: string;
  idempotencyKey: string;
  mode: TransferMode;
  outcome: "success" | "failed" | "unknown";
  createdAt: string;
};

export type DispatchResult =
  | {
      status: "success";
      mode: TransferMode;
      deliveryId?: string | undefined;
      toolResult?: unknown | undefined;
    }
  | { status: "failed"; code: string; message?: string | undefined }
  | { status: "unknown"; verificationHint?: string | undefined };

export type DocumentEnvelope = {
  fieldKey: string;
  filename: string;
  mimeType: string;
  byteSize: number;
  checksum: string;
  contentBase64: string;
};
