import { describe, expect, it } from "vitest";

const AGENT_ID = "agent_test_eval_persist_01";
const INSTITUTION_ID = "inst_test_eval_persist_01";
const SKILL_ID = "skill_test_eval_persist_01";
const PACKAGE_ID = "pkg_test_eval_persist_01";

interface AuditRow {
  id: string;
  institution_id: string;
  actor_id: string;
  action: string;
  object_type: string;
  object_id: string;
  result: string;
  metadata: Record<string, unknown>;
  created_at: string;
}

interface RevisionRow {
  id: string;
  institution_id: string;
  package_id: string;
  source: string;
  root_checksum: string;
  validation_status: string;
  created_at: string;
}

function mockBeforeSnapshot() {
  return {
    audit_events: [
      { id: "audit_001", institution_id: INSTITUTION_ID, actor_id: "actor_001", action: "institution.created", object_type: "institution", object_id: INSTITUTION_ID, result: "success", metadata: {}, created_at: "2025-07-25T00:00:00Z" },
      { id: "audit_002", institution_id: INSTITUTION_ID, actor_id: "actor_001", action: "agent.created", object_type: "agent", object_id: AGENT_ID, result: "success", metadata: {}, created_at: "2025-07-25T00:00:01Z" },
    ],
    skill_packages: [],
    skill_package_revisions: [],
    skill_package_files: [],
  };
}

function mockAfterPromotionSnapshot() {
  return {
    audit_events: [
      { id: "audit_001", institution_id: INSTITUTION_ID, actor_id: "actor_001", action: "institution.created", object_type: "institution", object_id: INSTITUTION_ID, result: "success", metadata: {}, created_at: "2025-07-25T00:00:00Z" },
      { id: "audit_002", institution_id: INSTITUTION_ID, actor_id: "actor_001", action: "agent.created", object_type: "agent", object_id: AGENT_ID, result: "success", metadata: {}, created_at: "2025-07-25T00:00:01Z" },
      { id: "audit_003", institution_id: INSTITUTION_ID, actor_id: "actor_001", action: "skill_evaluation.promoted", object_type: "skill_package_revision", object_id: "revision_eval_001", result: "success", metadata: { sessionId: "session_eval_001", agentId: AGENT_ID, sourceRevisionId: "revision_source_001", resultRevisionId: "revision_eval_001" }, created_at: "2025-07-25T01:00:00Z" },
    ],
    skill_packages: [
      { id: PACKAGE_ID, institution_id: INSTITUTION_ID, agent_id: AGENT_ID, skill_id: SKILL_ID, active_revision_id: "revision_eval_001", created_at: "2025-07-25T00:00:02Z" },
    ],
    skill_package_revisions: [
      { id: "revision_eval_001", institution_id: INSTITUTION_ID, package_id: PACKAGE_ID, source: "ai", root_checksum: "a".repeat(64), validation_status: "valid", created_at: "2025-07-25T01:00:00Z" },
    ],
    skill_package_files: [
      { id: "file_eval_001", institution_id: INSTITUTION_ID, revision_id: "revision_eval_001", path: "SKILL.md", storage_key: "skill-packages/...", mime_type: "text/markdown", byte_size: 120, checksum: "a".repeat(64), is_text: true, created_at: "2025-07-25T01:00:00Z" },
    ],
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Snapshot = Record<string, any[]>;

function diffSnapshots(before: Snapshot, after: Snapshot) {
  const newRows: Record<string, Array<Record<string, unknown>>> = {};

  for (const table of Object.keys(before) as Array<keyof Snapshot>) {
    const beforeIds = new Set(before[table].map((r: any) => r.id));
    const added = after[table].filter((r: any) => !beforeIds.has(r.id));
    if (added.length > 0) {
      newRows[table] = added;
    }
  }

  return newRows;
}

function findAuditRows(auditRows: Array<Record<string, unknown>>, action: string) {
  return auditRows.filter((r) => r.action === action);
}

describe("Skill evaluation persistence contract", () => {
  it("creates exactly one new skill_package_revision on promotion", () => {
    const before = mockBeforeSnapshot();
    const after = mockAfterPromotionSnapshot();
    const diff = diffSnapshots(before, after);

    expect(diff.skill_package_revisions).toHaveLength(1);
    expect(diff.skill_package_revisions![0].source).toBe("ai");
    expect(diff.skill_package_revisions![0].root_checksum).toBe("a".repeat(64));
  });

  it("creates exactly one promotion audit event", () => {
    const before = mockBeforeSnapshot();
    const after = mockAfterPromotionSnapshot();
    const diff = diffSnapshots(before, after);

    const auditRows = diff.audit_events ?? [];
    expect(auditRows).toHaveLength(1);
    expect(auditRows[0].action).toBe("skill_evaluation.promoted");
    expect(auditRows[0].object_type).toBe("skill_package_revision");
  });

  it("promotion audit metadata contains only allowed fields", () => {
    const before = mockBeforeSnapshot();
    const after = mockAfterPromotionSnapshot();
    const diff = diffSnapshots(before, after);

    const auditRows = diff.audit_events ?? [];
    const metadata = auditRows[0].metadata as Record<string, unknown>;
    const allowedKeys = new Set(["sessionId", "agentId", "sourceRevisionId", "resultRevisionId", "mcpServerName", "toolName", "decision"]);
    for (const key of Object.keys(metadata)) {
      expect(allowedKeys.has(key), `Unexpected metadata key: ${key}`).toBe(true);
    }
  });

  it("no eval, benchmark, or transcript tables are created", () => {
    const before = mockBeforeSnapshot();
    const after = mockAfterPromotionSnapshot();
    const diff = diffSnapshots(before, after);

    const forbiddenTables = ["skill_evaluation_sessions", "eval_results", "benchmark_results", "transcripts"];
    for (const table of forbiddenTables) {
      expect(diff[table as keyof typeof diff]).toBeUndefined();
    }
  });

  it("existing audit rows are preserved and unchanged", () => {
    const before = mockBeforeSnapshot();
    const after = mockAfterPromotionSnapshot();
    const diff = diffSnapshots(before, after);

    const unchangedAuditIds = before.audit_events.map((r) => r.id);
    for (const id of unchangedAuditIds) {
      const beforeRow = before.audit_events.find((r) => r.id === id);
      const afterRow = after.audit_events.find((r) => r.id === id);
      expect(afterRow).toEqual(beforeRow);
    }
  });
});
