import { z } from "zod";

export const institutionInput = z.object({
  name: z.string().trim().min(2).max(160),
  slug: z.string().trim().toLowerCase().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
});

export const institutionStatusInput = z.enum(["active", "inactive"]);
export const invitationInput = z.object({
  email: z.email().transform((value) => value.toLowerCase()),
});
export const memberStatusInput = z.enum(["active", "inactive"]);
