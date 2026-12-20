import { z } from "zod";

export const paginationFields = {
  page: z.number().optional(),
  pageSize: z.number().optional(),
  totalItems: z.number().optional(),
  totalPages: z.number().optional(),
};

export const institutionRefSchema = z.object({
  id: z.string(),
  name: z.string(),
});

export const institutionOwnerSchema = z.object({
  id: z.string(),
  name: z.string(),
  slug: z.string(),
  status: z.enum(["active", "inactive"]),
});

export const institutionApiRowSchema = z.object({
  id: z.string(),
  name: z.string(),
  slug: z.string(),
  status: z.enum(["active", "inactive"]),
  deactivated_at: z.string().nullable(),
  created_by: z.string().nullable(),
  logo_path: z.string().nullable().optional(),
});

export const auditApiEventSchema = z.object({
  id: z.number(),
  institution_id: z.string().nullish(),
  institution_name: z.string().nullish(),
  actor_id: z.string(),
  actor_name: z.string().nullable(),
  actor_email: z.string().nullable(),
  action: z.string(),
  object_type: z.string().nullable(),
  object_id: z.string().nullable(),
  target_type: z.string().nullish(),
  target_id: z.string().nullish(),
  result: z.string(),
  created_at: z.string(),
  metadata: z.unknown().optional(),
});

export const auditEventsResponseSchema = z.object({
  events: z.array(auditApiEventSchema),
  ...paginationFields,
});
