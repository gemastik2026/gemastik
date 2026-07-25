export type SandboxSelection = { agentId: string; scenarioId?: string };

export function resolveSandboxSelection(
  agents: Array<{ id: string; name: string; scenarios: Array<{ id: string }> }>,
  raw: { agentId?: string; scenarioId?: string }
): SandboxSelection {
  const agent = agents.find(a => a.id === raw.agentId) ?? (agents.length ? agents.toSorted((a, b) => a.name.localeCompare(b.name))[0] : null);
  if (!agent) return { agentId: "" };
  const scenarioId = agent.scenarios.some(s => s.id === raw.scenarioId) ? raw.scenarioId : undefined;
  return { agentId: agent.id, scenarioId };
}

export function sandboxSelectionHref(slug: string, sel: SandboxSelection): string {
  const params = new URLSearchParams({ agentId: sel.agentId });
  if (sel.scenarioId) params.set("scenarioId", sel.scenarioId);
  return `/workspace/${slug}/sandbox?${params.toString()}`;
}
