import { z } from "zod";
import type { ResourceOwnerSummary } from "@/lib/resources/management-context";
import type { McpCallResult, McpConnectionListItem } from "./types";

export const resourceOwnerSummarySchema: z.ZodType<ResourceOwnerSummary> = z.object({
  ownerScope: z.enum(["platform", "institution"]),
  institutionId: z.string().nullable(),
  institutionSlug: z.string().nullable(),
  institutionName: z.string().nullable(),
  institutionStatus: z.enum(["active", "inactive"]).nullable(),
});

const publicationSchema = z.object({
  isPublished: z.boolean(),
  publishedRevision: z.number().nullable(),
  publishedAt: z.string().nullable(),
  publishedBy: z.string().nullable(),
  pendingRevision: z.boolean(),
});
const countsSchema = z.object({
  tools: z.number(),
  activeTools: z.number(),
  skills: z.number(),
  activeSkills: z.number(),
});
const mcpConnectionListItemObject = z.object({
  id: z.string(),
  name: z.string(),
  endpoint: z.string(),
  authType: z.enum(["none", "bearer_token"]),
  status: z.enum(["unknown", "healthy", "unhealthy"]),
  discoveryRevision: z.number(),
  lastCheckedAt: z.string().nullable(),
  publication: publicationSchema.optional(),
  counts: countsSchema.optional(),
  owner: resourceOwnerSummarySchema,
});
export const mcpConnectionListItemSchema: z.ZodType<McpConnectionListItem> =
  mcpConnectionListItemObject;

export const mcpConnectionSchema = mcpConnectionListItemObject.extend({
  referenceAdapter: z.boolean(),
  credentialStored: z.boolean(),
  healthMetadata: z.unknown(),
  protocolRevision: z.string().nullable().optional(),
  skillsRevision: z.number().optional(),
});

const mcpToolSchema = z.object({
  id: z.string(),
  name: z.string(),
  qualifiedName: z.string(),
  description: z.string(),
  inputSchema: z.unknown(),
  capabilityMetadata: z.unknown(),
  discoveryRevision: z.number(),
  active: z.boolean(),
  adminDisabled: z.boolean().optional(),
});
const mcpRemoteSkillSchema = z.object({
  id: z.string(),
  uri: z.string(),
  name: z.string(),
  description: z.string(),
  digest: z.string(),
  revision: z.number(),
  is_active: z.boolean(),
  admin_disabled: z.boolean().optional(),
  resources: z.array(z.unknown()).optional(),
});
const toolsPageSchema = z.object({
  page: z.number(),
  pageSize: z.number(),
  totalItems: z.number(),
  totalPages: z.number(),
});

export const mcpConnectionDetailSchema = z.object({
  connection: mcpConnectionSchema,
  tools: z.array(mcpToolSchema),
  skills: z.array(mcpRemoteSkillSchema).optional(),
  toolsPage: toolsPageSchema.optional(),
});

export const mcpCallResultSchema: z.ZodType<McpCallResult> = z.object({
  status: z.enum(["success", "error", "unknown"]),
  result: z.unknown().optional(),
  error: z.string().optional(),
  validationFeedback: z.string().optional(),
  retryable: z.boolean(),
  verificationHint: z.string().optional(),
});
