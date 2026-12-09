import { describe, expect, it } from "vitest";
import { createSkillResourceReader } from "@/lib/gov-agent/skill-resource-repository";
import { sha256 } from "@/lib/skills/checksum";

const skillId = "00000000-0000-4000-8000-000000000001";
const revisionId = "00000000-0000-4000-8000-000000000002";

function fixture() {
  const text = new TextEncoder().encode("baris pertama\nbaris kedua\n");
  const image = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const locations = [
    {
      skillId,
      revisionId,
      path: "references/alur.md",
      mimeType: "text/markdown",
      byteSize: text.byteLength,
      checksum: sha256(text),
      isText: true,
      storageKey: "private/revision/alur",
    },
    {
      skillId,
      revisionId,
      path: "assets/logo.png",
      mimeType: "image/png",
      byteSize: image.byteLength,
      checksum: sha256(image),
      isText: false,
      storageKey: "private/revision/logo",
    },
  ];
  return {
    locations,
    bytes: new Map([
      ["private/revision/alur", text],
      ["private/revision/logo", image],
    ]),
  };
}

describe("skill resource reader", () => {
  it("reads verified text in bounded slices only for an active revision", async () => {
    const { locations, bytes } = fixture();
    const reader = createSkillResourceReader({
      locations,
      isActive: (id, revision) => id === skillId && revision === revisionId,
      downloadObject: async (key) => bytes.get(key)!,
    });

    await expect(
      reader({ skillId, revisionId, path: "references/alur.md", offset: 0, limit: 8 }),
    ).resolves.toMatchObject({ kind: "text", text: "baris pe", nextOffset: 8, end: false });
    await expect(
      reader({ skillId, revisionId, path: "references/alur.md", offset: 8, limit: 32 }),
    ).resolves.toMatchObject({ kind: "text", text: "rtama\nbaris kedua\n", end: true });
  });

  it("fails closed for inactive, traversal, checksum, and unsupported binary reads", async () => {
    const { locations, bytes } = fixture();
    const reader = createSkillResourceReader({
      locations,
      isActive: () => false,
      downloadObject: async (key) => bytes.get(key)!,
    });
    await expect(
      reader({ skillId, revisionId, path: "references/alur.md", offset: 0, limit: 10 }),
    ).rejects.toMatchObject({ code: "SKILL_RESOURCE_DENIED" });

    const activeReader = createSkillResourceReader({
      locations,
      isActive: () => true,
      downloadObject: async (key) =>
        key.endsWith("alur") ? new TextEncoder().encode("tampered") : bytes.get(key)!,
    });
    await expect(
      activeReader({ skillId, revisionId, path: "../alur.md", offset: 0, limit: 10 }),
    ).rejects.toMatchObject({ code: "SKILL_RESOURCE_PATH" });
    await expect(
      activeReader({ skillId, revisionId, path: "references/alur.md", offset: 0, limit: 10 }),
    ).rejects.toMatchObject({ code: "SKILL_RESOURCE_CHECKSUM" });
    await expect(
      activeReader({ skillId, revisionId, path: "assets/logo.png", offset: 0, limit: 10 }),
    ).resolves.toMatchObject({ kind: "image", mimeType: "image/png" });
  });
});
