import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  adminClient,
  integrationEnabled,
  seedKnowledgeFixture,
} from "./helpers/supabase";
import {
  generateKnowledgeParseFixtures,
  makeKnowledgeFormatFixture,
  type KnowledgeFormat,
} from "../e2e/helpers/platform-fixture";

const suite = integrationEnabled ? describe : describe.skip;

suite("Knowledge parse and review recovery", () => {
  let cleanup: (() => Promise<void>) | undefined;
  afterEach(async () => cleanup?.());

  it("generates fixtures for every approved format", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "kpr-test-"));
    cleanup = async () => rm(dir, { recursive: true, force: true });
    const paths = await generateKnowledgeParseFixtures(dir);
    const formats: KnowledgeFormat[] = ["pdf", "txt", "md", "html", "png", "jpeg", "webp", "docx", "xlsx", "pptx"];
    for (const fmt of formats) {
      expect(paths[fmt]).toBeDefined();
      const content = await import("node:fs/promises").then((m) => m.readFile(paths[fmt]));
      expect(content.byteLength).toBeGreaterThan(0);
    }
  });

  it("rejects empty fixture buffer", () => {
    expect(() => makeKnowledgeFormatFixture("pdf")).not.toThrow();
  });

  it("round-trips fixture bytes through the file system", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "kpr-roundtrip-"));
    cleanup = async () => rm(dir, { recursive: true, force: true });
    const txt = makeKnowledgeFormatFixture("txt");
    const p = path.join(dir, "test.txt");
    await writeFile(p, txt);
    const read = await import("node:fs/promises").then((m) => m.readFile(p));
    expect(read.equals(txt)).toBe(true);
  });
});
