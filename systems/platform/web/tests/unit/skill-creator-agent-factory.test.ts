import { describe, expect, it, vi } from "vitest";
import {
  buildCreatorAgent,
  type CreatorRunContext,
} from "@/lib/skill-creator/agent-factory";
import {
  CREATOR_TOOL_NAMES,
  type CreatorToolPorts,
} from "@/lib/skill-creator/tools";
import type { CreatorEvaluationResult, CreatorTestCase } from "@/lib/skill-creator/contracts";
import type { PinnedCreatorWorkflow } from "@/lib/skill-creator/workflow";

const WORKFLOW_REVISION_ID = "00000000-0000-4000-8000-000000000001";
const TEST_CASE_ID = "00000000-0000-4000-8000-000000000010";
const EVALUATION_ID = "00000000-0000-4000-8000-000000000011";

function qualityTestCase(): CreatorTestCase {
  return {
    id: TEST_CASE_ID,
    name: "Kasus dasar",
    prompt: "Jawab dengan OK.",
    criteria: [{ kind: "contains", value: "OK" }],
  };
}

function qualityEvaluation(): CreatorEvaluationResult {
  return {
    id: EVALUATION_ID,
    testCaseId: TEST_CASE_ID,
    candidate: { configuration: "candidate", response: "OK", toolCalls: [], criteria: [], passed: true, errorCode: null },
    baseline: { configuration: "baseline", response: "Tidak", toolCalls: [], criteria: [], passed: false, errorCode: null },
    comparison: { candidatePassed: true, baselinePassed: false, improved: true, summary: "Lolos." },
  };
}

function workflow(): PinnedCreatorWorkflow {
  return {
    skillId: "00000000-0000-4000-8000-000000000002",
    revisionId: WORKFLOW_REVISION_ID,
    rootChecksum: "a".repeat(64),
    instructions: "PINNED WORKFLOW: edit only the requested Agent Skill package.",
    files: [],
  };
}

function ports(): CreatorToolPorts {
  return {
    manager: {} as CreatorToolPorts["manager"],
    workflow: workflow(),
    validate: vi.fn(),
    searchKnowledge: vi.fn(),
    callReadOnlyMcp: vi.fn(),
    evaluate: vi.fn(),
  };
}

function runContext(): CreatorRunContext {
  return {
    actorId: "actor-1",
    scope: { kind: "platform" },
    signal: new AbortController().signal,
    sessionId: "creator-session-0001",
    workspaceVersion: 1,
    snapshot: {} as CreatorRunContext["snapshot"],
    validation: { status: "valid", errors: [], warnings: [] },
    testCases: [qualityTestCase()],
    evaluationResults: [qualityEvaluation()],
    target: { skillId: null, baselineRevisionId: null },
    terminalIntent: null,
  };
}

function tool(built: ReturnType<typeof buildCreatorAgent>, name: string) {
  const found = built.agent.tools.find((candidate) => candidate.name === name);
  if (!found) throw new Error(`missing tool ${name}`);
  return found as unknown as {
    invoke(runContext: never, input: string): Promise<unknown>;
  };
}

describe("Creator Agents SDK factory", () => {
  it("builds one pinned agent with exactly the approved serialized tools", () => {
    const context = runContext();
    const built = buildCreatorAgent({
      workflow: workflow(),
      ports: ports(),
      runContext: context,
      mode: "autopilot",
      boundaryInstruction: "Jangan mengubah file di luar paket.",
    });

    expect(built.agent.name).toBe("skill-creator-agent");
    expect(built.agent.tools.map((candidate) => candidate.name)).toEqual([...CREATOR_TOOL_NAMES]);
    expect(built.agent.modelSettings.parallelToolCalls).toBe(false);
    expect(built.agent.modelSettings.toolChoice).toBe("auto");
    expect(String(built.agent.instructions)).toContain("PINNED WORKFLOW");
    expect(String(built.agent.instructions)).toContain("Jangan mengubah file di luar paket.");
    expect(built.agent.tools.map((candidate) => candidate.name)).not.toEqual(
      expect.arrayContaining(["save", "publish", "archive", "delete_skill", "handoff"]),
    );
  });

  it("guards natural-language creation requests to one root package and deterministic metadata", () => {
    const built = buildCreatorAgent({
      workflow: workflow(),
      ports: ports(),
      runContext: runContext(),
    });
    const instructions = String(built.agent.instructions);

    expect(instructions).toContain("single package root");
    expect(instructions).toContain("Do not create a nested skill directory");
    expect(instructions).toContain("Do not run init_skill.py in the operation root");
    expect(instructions).toContain("init_skill.py");
    expect(instructions).toContain("generate_openai_yaml.py");
    expect(instructions).toContain("agents/openai.yaml must contain an interface object");
    expect(instructions).toContain("display_name");
    expect(instructions).toContain("short_description");
    expect(instructions).toContain("default_prompt");
    expect(instructions).toContain("with no angle brackets");
    expect(instructions).toContain("$brainstorming-poem");
    expect(instructions).toContain("Do not put instructions or a chat type in agents/openai.yaml");
    expect(instructions).toContain("SKILL.md must keep YAML frontmatter");
    expect(instructions).toContain("name: brainstorming-poem");
    expect(instructions).toContain("one exec_shell call to write both complete root files");
    expect(instructions).toContain("quick_validate command");
    expect(instructions).toContain("never replaces run_validation or run_behavioral_evaluation");
    expect(instructions).toContain("run_validation");
    expect(instructions).toContain("report_ready");
    expect(instructions).toContain("one new Skill package");
  });

  it("gives an existing-target agent an edit-only lifecycle boundary", () => {
    const built = buildCreatorAgent({
      workflow: workflow(),
      ports: ports(),
      runContext: { ...runContext(), target: { skillId: "skill-existing", baselineRevisionId: "revision-existing" } },
      mode: "autopilot",
    });
    const instructions = String(built.agent.instructions);
    expect(instructions).toContain("Revise the pinned existing Skill only");
    expect(instructions).toContain("Do not create a new Skill or a second package");
    expect(instructions).toContain("For this existing Skill revision");
    expect(instructions).not.toContain("For this new package");
    expect(instructions).not.toContain("For a new Skill, replace the starter");
  });

  it("keeps Zod argument validation and terminal state at the SDK boundary", async () => {
    const context = runContext();
    const built = buildCreatorAgent({ workflow: workflow(), ports: ports(), runContext: context });

    await expect(tool(built, "ask_admin").invoke(
      undefined as never,
      JSON.stringify({ question: "" }),
    )).rejects.toThrow();

    const waiting = await tool(built, "ask_admin").invoke(
      undefined as never,
      JSON.stringify({ question: "Lanjut?", context: null }),
    );
    expect(JSON.parse(String(waiting))).toMatchObject({ kind: "waiting_admin", status: "waiting_admin" });
    expect(context.terminalIntent).toMatchObject({ kind: "waiting_admin", question: "Lanjut?" });

    const denied = await tool(built, "run_validation").invoke(
      undefined as never,
      JSON.stringify({}),
    );
    expect(JSON.parse(String(denied))).toMatchObject({
      kind: "denied",
      code: "CREATOR_TERMINAL_STATE",
    });
  });

  it("marks report_ready as terminal and does not expose lifecycle tools", async () => {
    const context = runContext();
    const built = buildCreatorAgent({ workflow: workflow(), ports: ports(), runContext: context });
    const ready = await tool(built, "report_ready").invoke(
      undefined as never,
      JSON.stringify({ summary: "Siap ditinjau.", caveats: ["Perlu approval admin."] }),
    );

    expect(JSON.parse(String(ready))).toMatchObject({ kind: "ready", status: "ready" });
    expect(context.terminalIntent).toMatchObject({
      kind: "ready",
      summary: "Siap ditinjau.",
      caveats: ["Perlu approval admin."],
    });
    expect(context.terminalIntent).toHaveProperty("quality", {
      validation: "valid",
      passedTests: 1,
      totalTests: 1,
    });
  });

  it("refreshes the SDK run context after a promoted shell checkpoint", async () => {
    const context = runContext();
    const nextSnapshot = {
      workspaceVersion: 2,
      rootChecksum: "b".repeat(64),
      files: [],
    } as CreatorRunContext["snapshot"];
    const manager = {
      executeShell: vi.fn(async () => ({
        execution: {
          exitCode: 0,
          stdout: "",
          stderr: "",
          stdoutTruncated: false,
          stderrTruncated: false,
          timedOut: false,
          resourceLimit: "none" as const,
        },
        promoted: true,
        workspaceVersion: 2,
        snapshot: nextSnapshot,
        rootChecksum: nextSnapshot.rootChecksum,
        changedPaths: ["SKILL.md"],
        diff: {} as never,
        errorCode: null,
      })),
      getSession: vi.fn(async () => ({ snapshot: nextSnapshot })),
    } as unknown as CreatorToolPorts["manager"];
    const built = buildCreatorAgent({
      workflow: workflow(),
      ports: { ...ports(), manager },
      runContext: context,
    });

    await tool(built, "exec_shell").invoke(undefined as never, JSON.stringify({ command: "printf ok" }));

    expect(context.workspaceVersion).toBe(2);
    expect(context.snapshot).toBe(nextSnapshot);
    expect(manager.getSession).toHaveBeenCalled();
  });

  it("allows report_ready after a failed tool is successfully repaired", async () => {
    const context = runContext();
    context.contextItems = [{
      id: "00000000-0000-4000-8000-000000000099",
      kind: "tool_error",
      content: { tool: "exec_shell", code: "CREATOR_SHELL_COMMAND_FAILED", message: "gagal" },
    }];
    const nextSnapshot = {
      workspaceVersion: 2,
      rootChecksum: "c".repeat(64),
      files: [],
    } as CreatorRunContext["snapshot"];
    const manager = {
      executeShell: vi.fn(async () => ({
        execution: {
          exitCode: 0,
          stdout: "",
          stderr: "",
          stdoutTruncated: false,
          stderrTruncated: false,
          timedOut: false,
          resourceLimit: "none" as const,
        },
        promoted: false,
        workspaceVersion: 1,
        snapshot: context.snapshot,
        rootChecksum: context.snapshot.rootChecksum,
        changedPaths: [],
        diff: {} as never,
        errorCode: null,
      })),
      getSession: vi.fn(async () => ({ snapshot: nextSnapshot })),
    } as unknown as CreatorToolPorts["manager"];
    const built = buildCreatorAgent({
      workflow: workflow(),
      ports: { ...ports(), manager },
      runContext: context,
    });

    await tool(built, "exec_shell").invoke(undefined as never, JSON.stringify({ command: "printf repaired" }));
    const ready = await tool(built, "report_ready").invoke(
      undefined as never,
      JSON.stringify({ summary: "Siap.", caveats: [] }),
    );

    expect(JSON.parse(String(ready))).toMatchObject({ kind: "ready", status: "ready" });
    expect(context.contextItems?.some((item) => item.kind === "tool_error")).toBe(false);
  });
});
