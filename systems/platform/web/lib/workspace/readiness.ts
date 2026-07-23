type ScenarioRun = {
  id: string;
  scenarioId: string | null;
  agentId: string;
  status: string;
  target: string;
  createdAt: string;
};

type RequiredScenario = {
  id: string;
  agentId: string;
  required: boolean;
  lastRunId: string | null;
  run: ScenarioRun | null;
};

export function areRequiredScenariosReady(
  agent: { id: string; updatedAt: string },
  scenarios: RequiredScenario[],
) {
  return scenarios.filter((scenario) => scenario.required).every((scenario) => {
    const run = scenario.run;
    return run !== null
      && scenario.agentId === agent.id
      && run.id === scenario.lastRunId
      && run.scenarioId === scenario.id
      && run.agentId === agent.id
      && run.status === "passed"
      && run.target === "draft"
      && new Date(run.createdAt).getTime() >= new Date(agent.updatedAt).getTime();
  });
}

export function areAllMcpConnectionsHealthy(connections: Array<{ status: string }>) {
  return connections.length > 0 && connections.every((connection) => connection.status === "healthy");
}
