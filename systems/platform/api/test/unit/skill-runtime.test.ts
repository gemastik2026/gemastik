import { describe, expect, it, vi } from "vitest";
import {
  SkillRuntimeLoader,
  clarificationMessage,
  messageNamesService,
  mergeNamedServices,
  relevanceScore,
  resolveRequestedService,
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
  };
  const status = {
    id: "00000000-0000-4000-8000-0000000000a2",
    name: "Status Pengajuan Dukcapil",
    institution: "Dukcapil",
    connectionName: "Antrean",
    summary: "Cek status pengajuan",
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

  const melati = {
    id: "00000000-0000-4000-8000-0000000000b1",
    name: "Status Loket Uji",
    institution: "Dukcapil",
    connectionName: "QA-1505-R2-Melati",
    summary: "Cek status loket Melati, katalog reduced",
  };
  const kenanga = {
    id: "00000000-0000-4000-8000-0000000000b2",
    name: "Status Loket Uji",
    institution: "Dukcapil",
    connectionName: "QA-1505-R2-Kenanga",
    summary: "Cek status loket Kenanga, katalog awal",
  };
  const dpmptsp = {
    id: "00000000-0000-4000-8000-0000000000b3",
    name: "Status Loket Uji",
    institution: "DPMPTSP",
    connectionName: "QA-1505-R2-Kenanga",
    summary: "Cek status loket Kenanga, katalog baru",
  };

  it("selects same-named services by connection label, never by revision order", () => {
    expect(
      resolveRequestedService([melati, kenanga], "Saya ingin cek Status Loket Uji di Kenanga."),
    ).toEqual({ kind: "selected", service: kenanga });
    expect(
      resolveRequestedService([kenanga, melati], "Saya ingin cek Status Loket Uji di Melati."),
    ).toEqual({ kind: "selected", service: melati });
    expect(resolveRequestedService([melati, kenanga], "Bukan Melati, saya pilih Kenanga.")).toEqual(
      { kind: "selected", service: kenanga },
    );
  });

  it("asks for clarification when a same-named service has no disambiguating qualifier", () => {
    const resolution = resolveRequestedService(
      [melati, kenanga],
      "Saya ingin cek Status Loket Uji.",
    );
    expect(resolution.kind).toBe("ambiguous");
    if (resolution.kind === "ambiguous") {
      expect(resolution.services).toHaveLength(2);
      const text = clarificationMessage("Status Loket Uji", resolution.services);
      expect(text).toContain("QA-1505-R2-Melati");
      expect(text).toContain("QA-1505-R2-Kenanga");
    }
  });

  it("uses institution and connection when two institutions share a service name", () => {
    expect(resolveRequestedService([melati, dpmptsp], "Status Loket Uji DPMPTSP")).toEqual({
      kind: "selected",
      service: dpmptsp,
    });
    expect(
      resolveRequestedService([melati, dpmptsp], "Cek Status Loket Uji Kenanga di DPMPTSP"),
    ).toEqual({ kind: "selected", service: dpmptsp });
    expect(
      resolveRequestedService([melati], "Saya ingin cek Status Loket Uji di Kenanga."),
    ).toEqual({ kind: "unavailable", qualifiers: ["Kenanga"] });
  });

  it("collapses identical legacy duplicates from two connections of one institution", () => {
    const duplicate = {
      ...melati,
      id: "00000000-0000-4000-8000-0000000000b4",
      connectionName: "Dukcapil",
      summary: "Cek status pengajuan",
    };
    const duplicateOther = {
      ...duplicate,
      id: "00000000-0000-4000-8000-0000000000b5",
      connectionName: "Antrean",
    };
    const result = resolveRequestedService(
      [duplicateOther, duplicate],
      "Saya ingin mengurus status pengajuan",
    );
    expect(result.kind).toBe("selected");
    if (result.kind === "selected") {
      expect(result.service.connectionName).toBe("Antrean");
    }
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
