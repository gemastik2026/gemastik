import { SetMetadata } from "@nestjs/common";

export const IS_PUBLIC = "govagent:is_public";
export const CITIZEN_ALLOWED = "govagent:citizen_allowed";
export const INTERNAL_ONLY = "govagent:internal_only";

export const Public = () => SetMetadata(IS_PUBLIC, true);

export const CitizenAllowed = () => SetMetadata(CITIZEN_ALLOWED, true);

export const InternalOnly = () => SetMetadata(INTERNAL_ONLY, true);
