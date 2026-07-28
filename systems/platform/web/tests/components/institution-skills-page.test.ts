import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const pagePath = path.join(
  process.cwd(),
  "app/(management)/workspace/[institutionSlug]/agent/[agentId]/page.tsx",
);

describe("institution Skills page", () => {
  it("explains how Skills are organized and guided", () => {
    const source = fs.readFileSync(pagePath, "utf8");

    expect(source).toContain(
      "Kelola koleksi Skill untuk instansi Anda. Setiap Skill disimpan dalam folder terpisah dan menggunakan file SKILL.md sebagai panduan utama untuk menentukan fungsi serta cara penggunaannya.",
    );
  });
});
