import type {
  PublishCheck,
  PublishCheckContext,
  PublishCheckResult,
} from "./types";

function unique(values: string[]) {
  return [...new Set(values)].sort();
}

function check(
  code: PublishCheck["code"],
  passed: boolean,
  success: string,
  failure: string,
  objectIds: string[],
): PublishCheck {
  return { code, passed, message: passed ? success : failure, objectIds: passed ? [] : unique(objectIds) };
}

function fieldIsValid(field: PublishCheckContext["agent"]["skills"][number]["fields"][number]) {
  if (field.required && field.label.trim().length === 0) return false;
  const { minLength, maxLength, options, pattern } = field.validation;
  if (minLength !== undefined && maxLength !== undefined && minLength > maxLength) return false;
  if (field.fieldType === "select" && (!options || options.length === 0 || options.some((option) => option.trim().length === 0))) return false;
  if (pattern !== undefined) {
    try {
      new RegExp(pattern);
    } catch {
      return false;
    }
  }
  return true;
}

export function evaluatePublishChecks(context: PublishCheckContext): PublishCheckResult {
  const { agent } = context;
  const identityPassed = [agent.name, agent.description, agent.instructions, agent.fallbackMessage]
    .every((value) => value.trim().length > 0);
  const activeSkillPassed = agent.skills.some((skill) => skill.active);

  const invalidFields: string[] = [];
  for (const skill of agent.skills) {
    const counts = new Map<string, number>();
    for (const field of skill.fields) counts.set(field.fieldKey, (counts.get(field.fieldKey) ?? 0) + 1);
    for (const field of skill.fields) {
      if ((counts.get(field.fieldKey) ?? 0) > 1 || !fieldIsValid(field)) invalidFields.push(field.id);
    }
  }

  const requiredSourceIds = unique([
    ...agent.agentKnowledge.filter((scope) => scope.required).map((scope) => scope.sourceId),
    ...agent.skills.flatMap((skill) => skill.knowledge.filter((scope) => scope.required).map((scope) => scope.sourceId)),
  ]);
  const sourcesById = new Map(context.knowledgeSources.map((source) => [source.id, source]));
  const unavailableSourceIds = requiredSourceIds.filter((sourceId) => {
    const source = sourcesById.get(sourceId);
    return !source || !source.active || source.status !== "ready" || !source.activeRevisionId;
  });

  const requiredToolIds = unique(agent.skills.flatMap((skill) =>
    skill.tools.filter((mapping) => mapping.required).map((mapping) => mapping.toolId)));
  const toolsById = new Map(context.tools.map((tool) => [tool.id, tool]));
  const connectionsById = new Map(context.connections.map((connection) => [connection.id, connection]));
  const unavailableToolIds = requiredToolIds.filter((toolId) => {
    const tool = toolsById.get(toolId);
    const connection = tool ? connectionsById.get(tool.connectionId) : undefined;
    return !tool || !tool.active || !connection || tool.discoveryRevision !== connection.discoveryRevision;
  });
  const requiredConnectionIds = unique(requiredToolIds.flatMap((toolId) => {
    const connectionId = toolsById.get(toolId)?.connectionId;
    return connectionId ? [connectionId] : [];
  }));
  const unhealthyConnectionIds = requiredConnectionIds.filter((connectionId) =>
    connectionsById.get(connectionId)?.status !== "healthy");

  const runsByScenario = new Map(context.scenarioRuns.map((run) => [run.scenarioId, run]));
  const staleScenarioIds = agent.scenarios.filter((scenario) => scenario.required).flatMap((scenario) => {
    const run = runsByScenario.get(scenario.id);
    const passed = run
      && run.lastRunId !== null
      && run.runId === run.lastRunId
      && run.status === "passed"
      && run.target === "draft"
      && run.createdAt !== null
      && new Date(run.createdAt).getTime() >= new Date(agent.updatedAt).getTime();
    return passed ? [] : [scenario.id];
  });

  const invalidPolicyToolIds = context.documentPolicyMappings
    .filter((m) => !m.valid)
    .flatMap((m) => {
      const tool = toolsById.get(m.toolId);
      return tool && !tool.active ? [m.toolId] : [];
    });
  const activeToolIdsForMappings = context.documentPolicyMappings
    .filter((m) => m.valid)
    .map((m) => m.toolId);
  const inactivePolicyToolIds = activeToolIdsForMappings.filter((toolId) => {
    const tool = toolsById.get(toolId);
    return !tool || !tool.active;
  });
  const documentPolicyMappingPassed = context.documentPolicyMappings.length === 0
    || (invalidPolicyToolIds.length === 0 && inactivePolicyToolIds.length === 0
      && context.documentPolicyMappings.every((m) => m.valid));

  const checks: PublishCheck[] = [
    check("IDENTITY_COMPLETE", identityPassed, "Identitas agent lengkap.", "Lengkapi nama, deskripsi, instruksi, dan pesan fallback agent.", [agent.id]),
    check("ACTIVE_SKILL", activeSkillPassed, "Minimal satu skill aktif tersedia.", "Aktifkan minimal satu skill sebelum publikasi.", [agent.id]),
    check("FIELD_RULES", invalidFields.length === 0, "Semua aturan field valid.", "Perbaiki kunci, label, pola, batas, atau opsi field yang tidak valid.", invalidFields),
    check("REQUIRED_KNOWLEDGE_READY", unavailableSourceIds.length === 0, "Semua sumber pengetahuan wajib siap.", "Pastikan semua sumber wajib aktif, siap, dan memiliki revisi aktif.", unavailableSourceIds),
    check("REQUIRED_TOOLS_READY", unavailableToolIds.length === 0, "Semua tool wajib aktif dan terpetakan ke discovery terbaru.", "Petakan tool wajib yang aktif dari discovery terbaru.", unavailableToolIds),
    check("MCP_HEALTHY", unhealthyConnectionIds.length === 0, "Semua koneksi MCP wajib sehat.", "Pulihkan koneksi MCP yang digunakan tool wajib.", unhealthyConnectionIds),
    check("REQUIRED_SCENARIOS_PASSED", staleScenarioIds.length === 0, "Semua skenario wajib lulus pada draft terbaru.", "Jalankan kembali semua skenario wajib pada draft terbaru hingga lulus.", staleScenarioIds),
    check("DOCUMENT_POLICY_MAPPINGS", documentPolicyMappingPassed, "Semua kebijakan dokumen MCP valid dan tool aktif.", "Perbaiki kebijakan dokumen MCP yang tidak valid atau aktifkan tool yang diperlukan.", [...new Set([...invalidPolicyToolIds, ...inactivePolicyToolIds])]),
  ];
  return { checks, canPublish: checks.every((item) => item.passed) };
}
