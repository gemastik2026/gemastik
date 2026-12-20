import { SetMetadata } from "@nestjs/common";

export const IS_PUBLIC = "govagent:is_public";
export const CITIZEN_ALLOWED = "govagent:citizen_allowed";
export const INTERNAL_ONLY = "govagent:internal_only";

export const Public = () => SetMetadata(IS_PUBLIC, true);
