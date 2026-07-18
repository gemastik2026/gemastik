import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

describe("Next.js project contract", () => {
  it("provides the public identity assets", () => {
    const root = process.cwd();

    for (const file of [
      "public/images/pemkab-logo.png",
      "public/images/bojonegoro-landmarks.png",
      "public/images/bg-header-original.png",
      "public/images/gov-agent-mascot.png",
      "public/images/gov-agent-avatar.png",
    ]) {
      expect(fs.existsSync(path.join(root, file)), file).toBe(true);
    }
  });

  it("uses the verified original artwork for the landing hero", () => {
    const root = process.cwd();
    const assetPath = path.join(root, "public/images/bg-header-original.png");

    expect(fs.existsSync(assetPath), assetPath).toBe(true);

    const asset = fs.readFileSync(assetPath);
    const stylesheet = fs.readFileSync(path.join(root, "app/globals.css"), "utf8");

    expect(crypto.createHash("sha256").update(asset).digest("hex")).toBe(
      "eb36416f27a87a112642e301d5b5ad52c48ba33dbe62ab4f438a058a129b0f60",
    );
    expect(stylesheet).toContain(
      'background-image: url("/images/bg-header-original.png");',
    );
  });

  it("keeps the floating avatar independent from the full-body mascot", () => {
    const stylesheet = fs.readFileSync(
      path.join(process.cwd(), "app/globals.css"),
      "utf8",
    );

    expect(stylesheet).toContain(
      ".floating-agent__button .floating-agent__mascot",
    );
    expect(stylesheet).not.toContain("floating-agent-mascot-float");
    expect(stylesheet).not.toContain("scale(1.6)");
  });
});
