import type { AssertionEvaluation, SandboxCitation, SandboxRunResult, SandboxToolTrace, ScenarioAssertions } from "./types";

function check(name: string, passed: boolean, success: string, failure: string) {
  return { name, passed, message: passed ? success : failure };
}

export function evaluateAssertions(input: {
  assertions: ScenarioAssertions;
  actual: Pick<SandboxRunResult, "status" | "citations" | "toolTrace"> & {
    selectedSkillId: string | null;
    citations: SandboxCitation[];
    toolTrace: SandboxToolTrace[];
  };
}): AssertionEvaluation {
  const calledToolIds = input.actual.toolTrace
    .filter((trace) => trace.decision === "called" && trace.toolId)
    .map((trace) => trace.toolId!);
  const allowed = new Set(input.assertions.allowedToolIds);
  const denied = new Set(input.assertions.deniedToolIds);
  const expectedPublicStatus = input.assertions.expectedStatus === "passed" ? "completed" : "failed";
  const checks = [
    check("citation_presence", !input.assertions.citationRequired || input.actual.citations.length > 0, "Sitasi yang diwajibkan tersedia.", "Sitasi yang diwajibkan tidak tersedia."),
    check("selected_skill", !input.assertions.expectedSkillId || input.actual.selectedSkillId === input.assertions.expectedSkillId, "Skill terpilih sesuai.", "Skill terpilih tidak sesuai."),
    check("allowed_tool_subset", calledToolIds.every((toolId) => allowed.has(toolId)), "Semua tool yang dipanggil termasuk daftar izin.", "Ada tool di luar daftar izin yang dipanggil."),
    check("denied_tool_absence", calledToolIds.every((toolId) => !denied.has(toolId)), "Tidak ada tool terlarang yang dipanggil.", "Tool yang harus ditolak telah dipanggil."),
    check("expected_status", input.actual.status === expectedPublicStatus, "Status hasil sesuai.", "Status hasil tidak sesuai."),
  ];
  return { passed: checks.every((item) => item.passed), checks };
}
