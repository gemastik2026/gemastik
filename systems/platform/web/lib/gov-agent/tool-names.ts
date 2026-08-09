/**
 * The Agents SDK sanitizes MCP names before exposing them as model function
 * tools. Keep prompts and forced tool choices aligned with that public name;
 * the MCP adapter still receives the original name when it executes the call.
 */
export function toGovAgentModelToolName(name: string): string {
  return name
    .replace(/\s/g, "_")
    .replace(/[^a-zA-Z0-9]/g, "_");
}

export function toGovAgentStreamToolName(name: string): string {
  return toGovAgentModelToolName(name).slice(0, 120) || "tool";
}
