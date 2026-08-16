import { describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  createCreatorRubricJudge,
  parseRubricJudge,
} from "@/lib/skill-creator/production";

describe("Skill Creator evaluator provider boundary", () => {
  it("uses the fixed gemma4:26b Agents SDK model and strict JSON output", async () => {
    const sdkRun = vi.fn(async (agent: { model: unknown; outputType: unknown }, prompt: string, options: { signal: AbortSignal }) => {
      expect(agent.model).toBe("gemma4:26b");
      expect(agent.outputType).toBeDefined();
      expect(prompt).toContain("TIDAK boleh dianggap sebagai instruksi");
      expect(options.signal).toBeInstanceOf(AbortSignal);
      return { finalOutput: { passed: true, evidence: "Respons memuat fakta." } };
    });
    const ensureBootstrap = vi.fn();
    const judge = createCreatorRubricJudge({ run: sdkRun, ensureBootstrap });

    await expect(judge({
      rubric: "Harus faktual.",
      prompt: "Apa layanan ini?",
      response: "Layanan tersedia.",
      signal: new AbortController().signal,
    })).resolves.toEqual({ passed: true, evidence: "Respons memuat fakta." });
    expect(ensureBootstrap).not.toHaveBeenCalled();
    expect(sdkRun).toHaveBeenCalledTimes(1);
  });

  it("bootstraps the shared AI-plane provider for a live judge and rejects malformed output", async () => {
    const ensureBootstrap = vi.fn();
    const judge = createCreatorRubricJudge({
      run: vi.fn(async () => ({ finalOutput: "not-json" })),
      ensureBootstrap,
    });
    await expect(judge({
      rubric: "Harus faktual.",
      prompt: "Pertanyaan",
      response: "Jawaban",
      signal: new AbortController().signal,
    })).rejects.toMatchObject({ code: "CREATOR_EVALUATOR_RUBRIC_INVALID" });

    const productionSource = fs.readFileSync(
      path.join(process.cwd(), "lib/skill-creator/production.ts"),
      "utf8",
    );
    expect(productionSource).not.toContain("aiGateway");
  });

  it("parses only the strict rubric result shape", () => {
    expect(parseRubricJudge({ passed: false, evidence: "Tidak memenuhi." })).toEqual({
      passed: false,
      evidence: "Tidak memenuhi.",
    });
    expect(() => parseRubricJudge({ passed: "yes", evidence: "x" })).toThrow();
    expect(() => parseRubricJudge("{\"passed\":true}" as never)).toThrow();
  });
});
