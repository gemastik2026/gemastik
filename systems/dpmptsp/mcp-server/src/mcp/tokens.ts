import type { Logger as InstitutionLogger } from "../core/log";

export const INSTITUTION_CLIENT = Symbol("DPMPTSP_INSTITUTION_CLIENT");
export const MCP_LOGGER = Symbol("DPMPTSP_MCP_LOGGER");

export type McpLogger = InstitutionLogger;
