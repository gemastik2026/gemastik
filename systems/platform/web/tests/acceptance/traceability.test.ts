import fs from "node:fs";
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

const KNOWN_GATES = new Set([
  "gov_local", "hosted", "adapter", "e2e", "worker",
  "ppid_local", "ollama", "advisors",
  "purge",
]);

interface AcceptanceRow {
  id: string;
  criterion: string;
  owner: string;
  testIds: string[];
  requiredGates: string[];
  status: string;
}

function parseMatrix(): AcceptanceRow[] {
  const content = fs.readFileSync(
    resolveRepositoryPath(
      process.env.MVP_MATRIX_PATH ?? "docs/quality/gov-agent-mvp-acceptance.md",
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
      const cells = line.split("|").slice(1, -1).map((c) => c.trim());
      if (cells.length >= 6 && cells[0].startsWith("AC-")) {
        rows.push({
          id: cells[0],
          criterion: cells[1],
          owner: cells[2],
          testIds: cells[3].split(",").map((t) => t.trim().replace(/`/g, "")).filter(Boolean),
          requiredGates: cells[4].split(",").map((g) => g.trim().replace(/`/g, "")).filter(Boolean),
          status: cells[5],
        });
      }
    }
  }

  return rows;
}

describe("MVP acceptance traceability matrix", () => {
  const rows = parseMatrix();

  it("contains exactly 26 acceptance criteria (AC-01 through AC-26)", () => {
    expect(rows).toHaveLength(26);
  });

  it("has sequential AC-01 through AC-26 IDs", () => {
    const expected = Array.from({ length: 26 }, (_, i) =>
      `AC-${String(i + 1).padStart(2, "0")}`,
    );
    expect(rows.map((r) => r.id)).toEqual(expected);
  });

  it("every row has a non-empty criterion", () => {
    for (const row of rows) {
      expect(row.criterion, `${row.id} is missing criterion`).toBeTruthy();
    }
  });

  it("every row has a non-empty owner", () => {
    for (const row of rows) {
      expect(row.owner, `${row.id} is missing owner`).toBeTruthy();
    }
  });

  it("every row has non-empty test IDs", () => {
    for (const row of rows) {
      expect(row.testIds.length, `${row.id} has no test IDs`).toBeGreaterThan(0);
    }
  });

  it("every row has a valid status (passed|failed|not_run)", () => {
    const valid = new Set(["passed", "failed", "not_run"]);
    for (const row of rows) {
      expect(valid.has(row.status), `${row.id} has invalid status "${row.status}"`).toBe(true);
    }
  });

  it("every row references only known gate names", () => {
    for (const row of rows) {
      for (const gate of row.requiredGates) {
        expect(KNOWN_GATES.has(gate), `${row.id} references unknown gate "${gate}"`).toBe(true);
      }
    }
  });

  it("passed rows have non-empty owner, test IDs, and required gates (evidence rule)", () => {
    for (const row of rows) {
      if (row.status === "passed") {
        expect(row.owner, `${row.id} is passed but has empty owner`).not.toBe("");
        expect(row.testIds.length, `${row.id} is passed but has no test IDs`).toBeGreaterThan(0);
        expect(row.requiredGates.length, `${row.id} is passed but has no required gates`).toBeGreaterThan(0);
      }
    }
  });
});
