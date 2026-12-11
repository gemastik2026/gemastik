import { describe, expect, it, vi } from "vitest";
import {
  SkillRuntimeLoader,
  relevanceScore,
  searchTokens,
} from "../../src/conversations/agent/skill-runtime";

function loaderFor(rows: unknown[]) {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const dataSource = {
    query: vi.fn(async (sql: string, params: unknown[] = []) => {
      calls.push({ sql, params });
      if (/from public\.skills\b/.test(sql)) throw new Error("LOCAL_SKILL_READ");
      if (sql.includes("public.mcp_skills")) return rows;
      return [];
    }),
  };
  const loader = new SkillRuntimeLoader(dataSource as never, {} as never);
  return { loader, calls };
}

describe("MCP-only skill runtime", () => {
  it("searches stored MCP skills and never the local catalogue", async () => {
    const { loader, calls } = loaderFor([
      {
        id: "00000000-0000-4000-8000-000000000001",
        name: "informasi",
        description: "Panduan informasi",
        institution_name: "PPID",
      },
    ]);

    const results = await loader.search({
      agentId: "00000000-0000-4000-8000-000000000009",
      institutionId: "00000000-0000-4000-8000-000000000003",
      query: "informasi",
    });

    expect(results).toEqual([
      {
        id: "00000000-0000-4000-8000-000000000001",
        name: "informasi",
        institution: "PPID",
        summary: "Panduan informasi",
      },
    ]);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.sql).toContain("public.mcp_skills");
    expect(calls[0]?.sql).toContain("s.revision = c.discovery_revision");
    expect(calls[0]?.sql).not.toContain("public.skills");
  });

  it("cannot load a local package id as a skill entry", async () => {
    const { loader, calls } = loaderFor([]);
    const entry = await loader.loadEntry({
      agentId: "00000000-0000-4000-8000-000000000009",
      institutionId: null,
      skillId: "00000000-0000-4000-8000-000000000001",
    });

    expect(entry).toBeNull();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.sql).toContain("public.mcp_skills");
    expect(calls[0]?.sql).not.toContain("public.skills");
  });
});

describe("citizen service search ranking", () => {
  const rows = [
    {
      id: "00000000-0000-4000-8000-000000000101",
      name: "KTP Elektronik",
      description:
        "KTP Elektronik. Mengajukan KTP baru, KTP hilang, KTP rusak, ganti KTP, atau perubahan data KTP. Layanan pengajuan, bukan pelacakan status.",
      institution_name: "Dukcapil",
    },
    {
      id: "00000000-0000-4000-8000-000000000102",
      name: "Status Pengajuan Dukcapil",
      description:
        "Cek status pengajuan Dukcapil: sudah sampai mana, sudah jadi belum, sedang diproses, selesai. Lacak tiket KTP.",
      institution_name: "Dukcapil",
    },
  ];

  it("drops filler words but keeps intent words such as cek, jadi, and belum", () => {
    expect(searchTokens("cek KTP saya sudah jadi belum")).toEqual([
      "cek",
      "ktp",
      "sudah",
      "jadi",
      "belum",
    ]);
    expect(searchTokens("KTP saya hilang")).toEqual(["ktp", "hilang"]);
  });

  it("ranks the KTP application for 'KTP hilang'", async () => {
    const { loader, calls } = loaderFor(rows);
    const results = await loader.search({
      agentId: "00000000-0000-4000-8000-000000000009",
      institutionId: "00000000-0000-4000-8000-000000000003",
      query: "KTP hilang",
    });
    expect(results[0]?.name).toBe("KTP Elektronik");
    expect(calls[0]?.sql).toContain("unnest($3::text[])");
    expect(calls[0]?.params[2]).toEqual(["%ktp%", "%hilang%"]);
  });

  it("ranks the status skill for 'cek KTP saya sudah jadi belum'", async () => {
    const { loader } = loaderFor(rows);
    const results = await loader.search({
      agentId: "00000000-0000-4000-8000-000000000009",
      institutionId: null,
      query: "cek KTP saya sudah jadi belum",
    });
    expect(results.map((result) => result.name)).toEqual([
      "Status Pengajuan Dukcapil",
      "KTP Elektronik",
    ]);
  });

  it("gives name matches more weight than description matches", () => {
    expect(
      relevanceScore({
        query: "reklame",
        tokens: ["reklame"],
        name: "Izin Reklame",
        description: "Panduan umum.",
      }),
    ).toBeGreaterThan(
      relevanceScore({
        query: "reklame",
        tokens: ["reklame"],
        name: "Layanan Umum",
        description: "Termasuk reklame.",
      }),
    );
  });

  it("keeps two connections with an identical public name as separate entries", async () => {
    const { loader } = loaderFor([
      {
        id: "00000000-0000-4000-8000-000000000201",
        name: "Layanan Bersama",
        description: "Layanan bersama instansi A.",
        institution_name: "Instansi A",
      },
      {
        id: "00000000-0000-4000-8000-000000000202",
        name: "Layanan Bersama",
        description: "Layanan bersama instansi B.",
        institution_name: "Instansi B",
      },
    ]);
    const results = await loader.search({
      agentId: "00000000-0000-4000-8000-000000000009",
      institutionId: null,
      query: "layanan bersama",
    });
    expect(results).toHaveLength(2);
    expect(new Set(results.map((result) => result.id)).size).toBe(2);
    expect(results.map((result) => result.institution).sort()).toEqual([
      "Instansi A",
      "Instansi B",
    ]);
  });
});
