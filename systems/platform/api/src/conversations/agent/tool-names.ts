export function toGovAgentModelToolName(name: string): string {
  return name.replace(/\s/g, "_").replace(/[^a-zA-Z0-9]/g, "_");
}

export function toGovAgentStreamToolName(name: string): string {
  const modelName = toGovAgentModelToolName(name);
  const publicName =
    modelName === "read_skill_annotated_resource" ? "read_skill_resource" : modelName;
  return publicName.slice(0, 120) || "tool";
}
