import { SetMetadata } from "@nestjs/common";

export const IS_PUBLIC = "govagent:is_public";
export const CITIZEN_ALLOWED = "govagent:citizen_allowed";
export const INTERNAL_ONLY = "govagent:internal_only";

/** No session is required. Used for login, health, reset, invitation accept. */
export const Public = () => SetMetadata(IS_PUBLIC, true);

/** Staff session or an anonymous citizen binding cookie is accepted. */
export const CitizenAllowed = () => SetMetadata(CITIZEN_ALLOWED, true);

/** Worker/internal token only. */
export const InternalOnly = () => SetMetadata(INTERNAL_ONLY, true);
