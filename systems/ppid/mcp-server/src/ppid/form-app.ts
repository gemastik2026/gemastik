import { FORM_APP_HTML } from "@gemastik/mcp-apps/ui";

export const PPID_INFORMATION_FORM_APP_URI = "ui://ppid/permohonan-informasi.html";
export const PPID_OBJECTION_FORM_APP_URI = "ui://ppid/keberatan-informasi.html";

/**
 * The PPID information form now uses the shared, schema-driven MCP App from
 * `@gemastik/mcp-apps`. Field rendering, options, document requirements,
 * validation errors, focus handling and revision synchronisation live in that
 * package so every institution publishes the same experience.
 */
export const PPID_INFORMATION_FORM_APP_HTML = FORM_APP_HTML;
