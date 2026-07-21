export type SandboxSelection = { agentId: string; target: "draft" | "active_version"; scenarioId?: string };

export function resolveSandboxSelection(
  agents: Array<{ id: string; name: string; activeVersionId: string | null; scenarios: Array<{ id: string }>; activeVersionScenarios: Array<{ id: string }> }>,
  raw: { agentId?: string; target?: string; scenarioId?: string }
): SandboxSelection {
  const agent = agents.find(a => a.id === raw.agentId) ?? (agents.length ? agents.toSorted((a, b) => a.name.localeCompare(b.name))[0] : null);
  if (!agent) return { agentId: "", target: "draft" };
  const target = raw.target === "active_version" && agent.activeVersionId ? "active_version" : "draft";
  const scenarios = target === "draft" ? agent.scenarios : agent.activeVersionScenarios;
  const scenarioId = scenarios.some(s => s.id === raw.scenarioId) ? raw.scenarioId : undefined;
  return { agentId: agent.id, target, scenarioId };
}

export function sandboxSelectionHref(slug: string, sel: SandboxSelection): string {
  const params = new URLSearchParams({ agentId: sel.agentId, target: sel.target });
  if (sel.scenarioId) params.set("scenarioId", sel.scenarioId);
  return `/workspace/${slug}/sandbox?${params.toString()}`;
}
