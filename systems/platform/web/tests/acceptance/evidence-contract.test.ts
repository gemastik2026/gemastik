import fs from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const REPOSITORY_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../../..",
);

function resolveRepositoryPath(value: string): string {
  return path.isAbsolute(value) ? value : path.resolve(REPOSITORY_ROOT, value);
}

interface GateResult {
  id: string;
  command: string;
  status: "passed" | "failed";
  startedAt: string;
  finishedAt: string;
  skippedTests: number;
}

interface MvpRunEvidence {
  generatedAt: string;
  govAgentImplementationSha: string;
  ppidSha: string;
  gates: GateResult[];
}

interface AcceptanceRow {
  id: string;
  criterion: string;
  owner: string;
  testIds: string[];
  requiredGates: string[];
  status: string;
}

function parseMatrix(evidencePath?: string): AcceptanceRow[] {
  const content = fs.readFileSync(
    resolveRepositoryPath(
      evidencePath ?? process.env.MVP_MATRIX_PATH ?? "docs/quality/gov-agent-mvp-acceptance.md",
    ),
    "utf8",
  );

  const lines = content.split("\n");
  const rows: AcceptanceRow[] = [];
  let inTable = false;

  for (const line of lines) {
    if (line.startsWith("| ID |")) {
      inTable = true;
      continue;
    }
    if (line.startsWith("| ---")) continue;
    if (line.startsWith("|") && inTable) {
      const cells = line
        .split("|")
        .slice(1, -1)
        .map((c) => c.trim());
      if (cells.length >= 6 && cells[0].startsWith("AC-")) {
        rows.push({
          id: cells[0],
          criterion: cells[1],
          owner: cells[2],
          testIds: cells[3]
            .split(",")
            .map((t) => t.trim())
            .filter(Boolean),
          requiredGates: cells[4]
            .split(",")
            .map((g) => g.trim())
            .filter(Boolean),
          status: cells[5],
        });
      }
    }
  }

  return rows;
}

it("accepts passed AC only when every required gate ran without skips", () => {
  const evidencePath = resolveRepositoryPath(
    process.env.MVP_EVIDENCE_PATH ?? "docs/quality/gov-agent-mvp-run.json",
  );
  const evidence: MvpRunEvidence = JSON.parse(fs.readFileSync(evidencePath, "utf8"));
  expect(evidence.govAgentImplementationSha).toMatch(/^[0-9a-f]{40}$/);
  expect(evidence.ppidSha).toMatch(/^[0-9a-f]{40}$/);
  const evidenceCommit = execFileSync(
    "git",
    ["log", "-1", "--format=%H", "--", "docs/quality/gov-agent-mvp-run.json"],
    { cwd: REPOSITORY_ROOT, encoding: "utf8" },
  ).trim();
  const expectedGovAgentSha =
    process.env.MVP_EXPECTED_GOV_AGENT_SHA ??
    execFileSync("git", ["rev-parse", `${evidenceCommit}^`], {
      cwd: REPOSITORY_ROOT,
      encoding: "utf8",
    }).trim();
  expect(evidence.govAgentImplementationSha).toBe(expectedGovAgentSha);
  expect(evidence.ppidSha).toBe(
    execFileSync(
      "git",
      ["-C", process.env.PPID_REPO_PATH ?? "/home/faishal/ppid", "rev-parse", "HEAD"],
      { encoding: "utf8" },
    ).trim(),
  );
  for (const gate of evidence.gates) {
    expect(gate.status).toBe("passed");
    expect(gate.skippedTests).toBe(0);
  }
  for (const row of parseMatrix().filter((row) => row.status === "passed")) {
    expect(row.owner).not.toBe("");
    expect(row.testIds).not.toEqual([]);
    expect(
      row.requiredGates.every((id) =>
        evidence.gates.some((gate) => gate.id === id && gate.status === "passed"),
      ),
    ).toBe(true);
  }
});

describe("owner-scoped agent resource evidence contract", () => {
  const doc = fs.readFileSync(
    resolveRepositoryPath("docs/quality/owner-scoped-agent-resources-acceptance.md"),
    "utf8",
  );

  const FORBIDDEN_EVIDENCE = ["credential", "signed urls", "raw content", "external raw error"];

  it("documents that evidence excludes credentials, signed URLs, raw content, and external raw errors", () => {
    expect(doc).toMatch(
      /Evidence excludes credentials, signed URLs, raw content, and external raw errors/i,
    );
    for (const token of FORBIDDEN_EVIDENCE) {
      expect(doc.toLowerCase()).toContain(token.toLowerCase());
    }
  });

  it("scopes automated evidence to owner-scoped test files and gate scripts", () => {
    expect(doc).toContain("tests/acceptance/owner-scoped-agent-resources.test.ts");
    expect(doc).toContain("supabase/tests/owner_scoped_agent_resources.test.sql");
    expect(doc).toContain("scripts/owner-scoped-resource-cutover.ts");
    expect(doc).toContain("npm run resources:cutover -- --phase=clean-verify");
  });

  it("keeps the activation gate the human-run deployment smoke", () => {
    expect(doc).toMatch(/Activation is the human gate/i);
    expect(doc).toMatch(/no application backup/i);
    expect(doc).toMatch(/services stopped at that checkpoint/i);
  });
});
