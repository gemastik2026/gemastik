import { describe, expect, it, vi } from "vitest";
import {
  SkillRuntimeLoader,
  messageNamesService,
  mergeNamedServices,
  relevanceScore,
  searchTokens,
} from "../../src/conversations/agent/skill-runtime";

function loaderFor(rows: unknown[]) {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const dataSource = {
    query: vi.fn((sql: string, params: unknown[] = []) => {
      try {
        calls.push({ sql, params });
        if (/from public\.skills\b/.test(sql)) throw new Error("LOCAL_SKILL_READ");
        if (sql.includes("public.mcp_skills")) return Promise.resolve(rows);
        return Promise.resolve([]);
      } catch (__error) {
        return Promise.reject(
          __error instanceof Error
            ? __error
            : new Error(typeof __error === "string" ? __error : "Operasi gagal"),
        );
      }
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
        connection_name: "PPID Utama",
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
        connectionName: "PPID Utama",
        summary: "Panduan informasi",
        publicFacts: {},
      },
    ]);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.sql).toContain("public.mcp_skills");
    expect(calls[0]?.sql).toContain("public.mcp_skill_revisions");
    expect(calls[0]?.sql).toContain("sr.revision = c.published_revision");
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
      connection_name: "Dukcapil",
    },
    {
      id: "00000000-0000-4000-8000-000000000102",
      name: "Status Pengajuan Dukcapil",
      description:
        "Cek status pengajuan Dukcapil: sudah sampai mana, sudah jadi belum, sedang diproses, selesai. Lacak tiket KTP.",
      institution_name: "Dukcapil",
      connection_name: "Antrean",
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
        connection_name: "Koneksi A",
      },
      {
        id: "00000000-0000-4000-8000-000000000202",
        name: "Layanan Bersama",
        description: "Layanan bersama instansi B.",
        institution_name: "Instansi B",
        connection_name: "Koneksi B",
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

describe("explicitly named services in a citizen message", () => {
  const fixtureA = {
    id: "00000000-0000-4000-8000-0000000000a1",
    name: "Fixture A",
    institution: "Dukcapil",
    connectionName: "Fixture A",
    summary: "Layanan fixture A",
    publicFacts: {},
  };
  const status = {
    id: "00000000-0000-4000-8000-0000000000a2",
    name: "Status Pengajuan Dukcapil",
    institution: "Dukcapil",
    connectionName: "Antrean",
    summary: "Cek status pengajuan",
    publicFacts: {},
  };

  it("matches full service names as whole words only", () => {
    expect(
      messageNamesService("Cek status contoh melalui Fixture A dengan kata uji-warga", "Fixture A"),
    ).toBe(true);
    expect(messageNamesService("fixture a", "Fixture A")).toBe(true);
    expect(messageNamesService("Fixture AB", "Fixture A")).toBe(false);
    expect(messageNamesService("Fixture", "Fixture A")).toBe(false);
  });

  it("moves the named service ahead of a generic status match", () => {
    const merged = mergeNamedServices([status, fixtureA], [fixtureA], 8);
    expect(merged.map((result) => result.name)).toEqual(["Fixture A", "Status Pengajuan Dukcapil"]);
  });

  it("keeps the result when nothing was named explicitly", () => {
    expect(mergeNamedServices([status], [], 8)).toEqual([status]);
  });

  it("gives institution and connection matches weight in ranking", () => {
    expect(
      relevanceScore({
        query: "status loket uji dpmptsp",
        tokens: ["status", "loket", "uji", "dpmptsp"],
        name: "Status Loket Uji",
        description: "Cek status loket.",
        institution: "DPMPTSP",
        connectionName: "Kenanga",
      }),
    ).toBeGreaterThan(
      relevanceScore({
        query: "status loket uji dpmptsp",
        tokens: ["status", "loket", "uji", "dpmptsp"],
        name: "Status Loket Uji",
        description: "Cek status loket.",
        institution: "Dukcapil",
        connectionName: "Melati",
      }),
    );
  });

  it("does not exceed the requested limit", () => {
    const merged = mergeNamedServices([status, fixtureA], [fixtureA], 1);
    expect(merged).toEqual([fixtureA]);
  });

  it("never drops an explicitly named service to satisfy a small limit", () => {
    const other = { ...status, id: "00000000-0000-4000-8000-0000000000a3", name: "Status PPID" };
    const merged = mergeNamedServices([status, other, fixtureA], [fixtureA], 2);
    expect(merged.map((result) => result.name)).toEqual(["Fixture A", "Status Pengajuan Dukcapil"]);
  });
});
