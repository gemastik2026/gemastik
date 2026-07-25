import { describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import {
  promoteEvaluationCandidate,
} from "@/lib/skill-evaluations/promotion";
import type { PromotionBundle } from "@/lib/skill-evaluations/promotion";

const SESSION_ID = "00000000-0000-4000-8000-000000000001";
const CANDIDATE_ID = "00000000-0000-4000-8000-000000000002";
const AGENT_ID = "00000000-0000-4000-8000-000000000003";
const INSTITUTION_ID = "00000000-0000-4000-8000-000000000004";
const SOURCE_REVISION_ID = "00000000-0000-4000-8000-000000000005";
const NEW_REVISION_ID = "00000000-0000-4000-8000-000000000006";
const WORKSPACE_KEY = "test-workspace-key";

const PROMOTION_INPUT = {
  sessionId: SESSION_ID,
  candidateId: CANDIDATE_ID,
  agentId: AGENT_ID,
  institutionId: INSTITUTION_ID,
  sourceRevisionId: SOURCE_REVISION_ID,
};

function validArchive() {
  return `---
name: test-skill
description: Test description
---
Test instructions
`;
}

function invalidFrontmatterArchive() {
  return `---
name: test-skill
extra: unknown
---
Test instructions
`;
}

function makeValidBundle(): PromotionBundle {
  const content = validArchive();
  const archive = Buffer.from(content);
  const archiveChecksum = createHash("sha256").update(archive).digest("hex");
  return {
    candidateId: CANDIDATE_ID,
    sourceRevisionId: SOURCE_REVISION_ID,
    rootChecksum: archiveChecksum,
    archiveChecksum,
    archiveBase64: archive.toString("base64"),
    files: [
      {
        path: "SKILL.md",
        mimeType: "text/markdown",
        byteSize: archive.length,
        checksum: archiveChecksum,
      },
    ],
  };
}

type Deps = ReturnType<typeof makeDeps>;

function makeDeps(overrides?: { fault?: "path" | "checksum" | "frontmatter" | "size" | "rootChecksum" }) {
  const fault = overrides?.fault;
  const content = fault === "frontmatter" ? invalidFrontmatterArchive() : validArchive();
  const archive = Buffer.from(content);
  const archiveChecksum = createHash("sha256").update(archive).digest("hex");

  const bundle: PromotionBundle = {
    candidateId: CANDIDATE_ID,
    sourceRevisionId: SOURCE_REVISION_ID,
    rootChecksum: fault === "rootChecksum" ? "0".repeat(64) : archiveChecksum,
    archiveChecksum: fault === "checksum" ? "0".repeat(64) : archiveChecksum,
    archiveBase64: archive.toString("base64"),
    files: [
      {
        path: fault === "path" ? "WRONG.md" : "SKILL.md",
        mimeType: "text/markdown",
        byteSize: fault === "size" ? archive.length + 1 : archive.length,
        checksum: archiveChecksum,
      },
    ],
  };

  const clientCommand = vi.fn().mockResolvedValue({
    type: "promotion_bundle",
    bundle,
  });

  const shouldValidate =
    fault !== "path" && fault !== "frontmatter" && fault !== "size";
  const validator = {
    validatePackageFilesWithBytes: vi
      .fn()
      .mockResolvedValue({ valid: shouldValidate }),
  };

  const commit = vi.fn().mockResolvedValue({ revisionId: NEW_REVISION_ID });
  const auditAppend = vi.fn().mockResolvedValue(undefined);
  const evaluatorDelete = vi.fn().mockResolvedValue(undefined);

  return {
    client: { command: clientCommand },
    workspaceKey: WORKSPACE_KEY,
    validator,
    repo: { commit },
    lockVersion: 1,
    audit: { append: auditAppend },
    evaluatorDelete,
  };
}

describe("Skill evaluation promotion", () => {
  it("revalidates candidate bytes and preserves the old revision", async () => {
    const result = await promoteEvaluationCandidate(PROMOTION_INPUT, makeDeps());

    expect(result.revisionId).toBe(NEW_REVISION_ID);
    expect(result.revisionId).not.toBe(SOURCE_REVISION_ID);
  });

  it("rejects a bundle with invalid candidateId", async () => {
    const deps = makeDeps();
    deps.client.command = vi.fn().mockResolvedValue({
      type: "promotion_bundle",
      bundle: { ...makeValidBundle(), candidateId: "00000000-0000-4000-8000-999999999999" },
    });

    await expect(
      promoteEvaluationCandidate(PROMOTION_INPUT, deps),
    ).rejects.toThrow("PROMOTION_BUNDLE_INVALID");
    expect(deps.repo.commit).not.toHaveBeenCalled();
  });

  it("rejects a bundle with invalid response type", async () => {
    const deps = makeDeps();
    deps.client.command = vi.fn().mockResolvedValue({ type: "rejected", reason: "no candidate" });

    await expect(
      promoteEvaluationCandidate(PROMOTION_INPUT, deps),
    ).rejects.toThrow("PROMOTION_BUNDLE_INVALID");
    expect(deps.repo.commit).not.toHaveBeenCalled();
  });

  it.each(["path", "checksum", "frontmatter", "size", "rootChecksum"] as const)(
    "rejects a bundle with invalid %s and creates no revision",
    async (fault) => {
      const broken = makeDeps({ fault });

      await expect(
        promoteEvaluationCandidate(PROMOTION_INPUT, broken),
      ).rejects.toThrow("PROMOTION_BUNDLE_INVALID");
      expect(broken.repo.commit).not.toHaveBeenCalled();
    },
  );

  it("audits only IDs and decision without storing full archive", async () => {
    const deps = makeDeps();

    await promoteEvaluationCandidate(PROMOTION_INPUT, deps);

    expect(deps.audit.append).toHaveBeenCalledTimes(1);
    const entry = deps.audit.append.mock.calls[0][0];
    expect(entry.action).toBe("skill_evaluation.promoted");
    expect(entry.objectType).toBe("skill_package_revision");
    expect(entry.objectId).toBe(NEW_REVISION_ID);
    expect(entry.metadata).toEqual({
      sessionId: SESSION_ID,
      agentId: AGENT_ID,
      sourceRevisionId: SOURCE_REVISION_ID,
      resultRevisionId: NEW_REVISION_ID,
    });
  });

  it("commits revision with source ai and model gemma4:31b", async () => {
    const deps = makeDeps();

    await promoteEvaluationCandidate(PROMOTION_INPUT, deps);

    expect(deps.repo.commit).toHaveBeenCalledWith(
      expect.objectContaining({
        source: "ai",
        model: "gemma4:31b",
        lockVersion: 1,
      }),
    );
  });

  it("deletes evaluator session after successful promotion", async () => {
    const deps = makeDeps();

    await promoteEvaluationCandidate(PROMOTION_INPUT, deps);

    expect(deps.evaluatorDelete).toHaveBeenCalledWith(SESSION_ID);
  });

  it("succeeds even if evaluator session deletion fails", async () => {
    const deps = makeDeps();
    deps.evaluatorDelete = vi.fn().mockRejectedValue(new Error("NETWORK_ERROR"));

    const result = await promoteEvaluationCandidate(PROMOTION_INPUT, deps);

    expect(result.revisionId).toBe(NEW_REVISION_ID);
    expect(deps.repo.commit).toHaveBeenCalledTimes(1);
  });

  it("rejects when client returns an archive with mismatched checksum", async () => {
    const deps = makeDeps();
    const bundle = makeValidBundle();
    bundle.archiveBase64 = Buffer.from("tampered").toString("base64");
    deps.client.command = vi.fn().mockResolvedValue({
      type: "promotion_bundle",
      bundle,
    });

    await expect(
      promoteEvaluationCandidate(PROMOTION_INPUT, deps),
    ).rejects.toThrow("PROMOTION_BUNDLE_INVALID");
    expect(deps.repo.commit).not.toHaveBeenCalled();
  });
});
