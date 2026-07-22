import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const componentSource = readFileSync("components/gov-agent.tsx", "utf8");
const dialogSource = readFileSync("components/gov-agent/dialog.tsx", "utf8");

describe("Gov-Agent server/client boundary", () => {
  it("keeps server runtime imports out of client components", () => {
    expect(componentSource).not.toContain('from "@/lib/gov-agent"');
    expect(dialogSource).not.toContain('from "@/lib/gov-agent"');
    expect(componentSource).toContain('from "@/app/actions/gov-agent"');
  });
});
