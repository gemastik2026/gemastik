import { describe, expect, it } from "vitest";
import { withComputedIntegrity } from "@/lib/skills/integrity";

describe("withComputedIntegrity", () => {
  it("recomputes checksum and byte size for text files", () => {
    const [file] = withComputedIntegrity([
      {
        id: "f1",
        path: "references/catatan.md",
        mimeType: "text/plain",
        byteSize: 0,
        checksum: "",
        isText: true,
        text: "CATATAN-EDIT-20261210",
        stagedFileToken: null,
        origin: { kind: "inline" as const },
      },
    ]);
    expect(file.checksum).toMatch(/^[a-f0-9]{64}$/);
    expect(file.byteSize).toBe(Buffer.byteLength("CATATAN-EDIT-20261210"));
  });

  it("leaves binary files untouched", () => {
    const [file] = withComputedIntegrity([
      {
        id: "f2",
        path: "logo.png",
        mimeType: "image/png",
        byteSize: 5,
        checksum: "a".repeat(64),
        isText: false,
        text: null,
        stagedFileToken: null,
        origin: { kind: "inline" as const },
      },
    ]);
    expect(file.checksum).toBe("a".repeat(64));
  });
});
