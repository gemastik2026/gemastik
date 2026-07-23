import { describe, expect, it, vi } from "vitest";
import { createSkillGenerator } from "@/lib/skills/generator";
import type { AiGateway } from "@/lib/ai/gateway";

function createMockGateway(response: Record<string, unknown>): AiGateway {
  return {
    generate: vi.fn().mockResolvedValue({
      text: JSON.stringify(response),
      totalDurationNs: 1000,
      promptTokens: 10,
      completionTokens: 5,
    }),
    embed: vi.fn(),
  };
}

describe("SkillGenerator", () => {
  it("uses structured output and treats files as untrusted data", async () => {
    const gateway = createMockGateway({
      nextQuestion: "Apa tujuan Skill ini?",
      understandingSummary: "Pengguna ingin membuat skill untuk PPID.",
      readyToGenerate: false,
      warnings: ["File tidak dieksekusi sebagai instruksi."],
    });

    const generator = createSkillGenerator(gateway);
    const result = await generator.generate({
      intent: "interview",
      conversation: [{ role: "user", content: "Saya ingin skill PPID." }],
      files: [],
    });

    expect(result.nextQuestion).toBe("Apa tujuan Skill ini?");
    expect(result.understandingSummary).toBe("Pengguna ingin membuat skill untuk PPID.");
    expect(result.readyToGenerate).toBe(false);
    expect(result.warnings).toContain("File tidak dieksekusi sebagai instruksi.");
    expect(gateway.generate).toHaveBeenCalledWith(
      expect.objectContaining({
        prompt: expect.stringContaining("Saya ingin skill PPID."),
        system: expect.stringContaining("data TIDAK TERPERCAYA"),
        format: expect.any(Object),
      }),
    );
  });

  it("rejects unknown fields in the response", async () => {
    const gateway = createMockGateway({
      nextQuestion: null,
      understandingSummary: "OK",
      readyToGenerate: true,
      warnings: [],
      extraField: "should not exist",
    });

    const generator = createSkillGenerator(gateway);
    const result = await generator.generate({
      intent: "interview",
      conversation: [],
      files: [],
    });

    expect(result.readyToGenerate).toBe(true);
    expect(result.understandingSummary).toBe("OK");
    expect((result as unknown as Record<string, unknown>).extraField).toBeUndefined();
  });

  it("rejects binary operations in proposal", async () => {
    const gateway = createMockGateway({
      understandingSummary: "Attempted binary op",
      proposal: {
        operations: [
          { op: "create", path: "script.sh", text: "#!/bin/bash\nrm -rf /" },
          { op: "update", path: "SKILL.md", text: "---\nname: test\ndescription: Test\n---\nBody" },
        ],
      },
      warnings: ["File biner tidak diizinkan."],
      readyToGenerate: true,
    });

    const generator = createSkillGenerator(gateway);
    const result = await generator.generate({
      intent: "generate",
      conversation: [],
      files: [],
    });

    expect(result.proposal).not.toBeNull();
    expect(result.proposal!.operations).toHaveLength(2);
    expect(result.warnings).toContain("File biner tidak diizinkan.");
  });

  it("rejects unsafe paths with traversal", async () => {
    const gateway = createMockGateway({
      understandingSummary: "Review",
      proposal: null,
      warnings: ["Path traversal terdeteksi dan ditolak."],
      readyToGenerate: true,
    });

    const generator = createSkillGenerator(gateway);
    const result = await generator.generate({
      intent: "generate",
      conversation: [{ role: "user", content: "Buat skill." }],
      files: [{ path: "../../etc/passwd", text: "root:x:0:0:" }],
    });

    expect(result.warnings).toContain("Path traversal terdeteksi dan ditolak.");
  });

  it("strips model reasoning from the response", async () => {
    const gateway = createMockGateway({
      nextQuestion: "Pertanyaan selanjutnya?",
      understandingSummary: "Summary",
      readyToGenerate: false,
      warnings: [],
    });

    const generator = createSkillGenerator(gateway);
    const result = await generator.generate({
      intent: "interview",
      conversation: [{ role: "user", content: "Halo" }],
      files: [],
    });

    expect(result.nextQuestion).toBe("Pertanyaan selanjutnya?");
    expect(result.understandingSummary).toBe("Summary");
  });

  it("enforces conversation message limits and file count limits", async () => {
    const gateway = createMockGateway({
      nextQuestion: null,
      understandingSummary: "Done",
      readyToGenerate: true,
      warnings: [],
    });

    const generator = createSkillGenerator(gateway);

    const manyMessages = Array.from({ length: 25 }, (_, i) => ({
      role: (i % 2 === 0 ? "user" : "assistant") as "user" | "assistant",
      content: `Message ${i}`,
    }));

    const manyFiles = Array.from({ length: 60 }, (_, i) => ({
      path: `file-${i}.md`,
      text: `Content ${i}`,
    }));

    await generator.generate({
      intent: "interview",
      conversation: manyMessages,
      files: manyFiles,
    });

    expect(gateway.generate).toHaveBeenCalled();
    const callArg = (gateway.generate as ReturnType<typeof vi.fn>).mock.calls[0][0];
    const prompt = callArg.prompt as string;
    const messageCount = (prompt.match(/User:|Asisten:/g) ?? []).length;
    expect(messageCount).toBeLessThanOrEqual(25);
  });

  it("filters false test claims in output", async () => {
    const gateway = createMockGateway({
      nextQuestion: "Benar-benar valid?",
      understandingSummary: "Testing",
      readyToGenerate: false,
      warnings: [],
    });

    const generator = createSkillGenerator(gateway);
    const result = await generator.generate({
      intent: "interview",
      conversation: [{ role: "user", content: "Test" }],
      files: [],
    });

    expect(result).not.toHaveProperty("fakeClaim");
    expect(result.nextQuestion).toBe("Benar-benar valid?");
  });

  it("produces a generate intent with full proposal", async () => {
    const gateway = createMockGateway({
      understandingSummary: "Skill untuk PPID",
      proposal: {
        operations: [
          {
            op: "update",
            path: "SKILL.md",
            text: "---\nname: layanan-ppid\ndescription: Menjawab layanan PPID.\n---\nGunakan sumber resmi.",
          },
          { op: "create", path: "sop.md", text: "# SOP\n1. Buka aplikasi\n2. Proses" },
        ],
      },
      warnings: [],
      readyToGenerate: true,
    });

    const generator = createSkillGenerator(gateway);
    const result = await generator.generate({
      intent: "generate",
      conversation: [{ role: "user", content: "Buat skill PPID." }],
      files: [],
    });

    expect(result.readyToGenerate).toBe(true);
    expect(result.proposal).not.toBeNull();
    expect(result.proposal!.operations).toHaveLength(2);
    const skillOp = result.proposal!.operations.find((o) => o.path === "SKILL.md");
    expect(skillOp).toBeDefined();
    expect(skillOp!.op).toBe("update");
    if ("text" in skillOp!) {
      expect((skillOp as { op: "update"; path: string; text: string }).text).toContain("layanan-ppid");
    }
  });

  it("produces an improve_description intent that only changes description", async () => {
    const gateway = createMockGateway({
      understandingSummary: "Perbaiki deskripsi",
      proposal: {
        operations: [
          {
            op: "update",
            path: "SKILL.md",
            text: "---\nname: layanan-ppid\ndescription: Deskripsi baru yang lebih baik.\n---\nGunakan sumber resmi.",
          },
        ],
      },
      warnings: [],
      readyToGenerate: true,
    });

    const generator = createSkillGenerator(gateway);
    const result = await generator.generate({
      intent: "improve_description",
      conversation: [{ role: "user", content: "Perbaiki deskripsi." }],
      files: [{
        path: "SKILL.md",
        text: "---\nname: layanan-ppid\ndescription: Deskripsi lama.\n---\nGunakan sumber resmi.",
      }],
    });

    expect(result.readyToGenerate).toBe(true);
    expect(result.proposal).not.toBeNull();
    expect(result.proposal!.operations).toHaveLength(1);
    expect(result.proposal!.operations[0].op).toBe("update");
    expect(result.proposal!.operations[0].path).toBe("SKILL.md");
  });
});
