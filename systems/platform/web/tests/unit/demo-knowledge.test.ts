import { describe, expect, it } from "vitest";
import {
  demoKnowledgeSources,
  demoScrapeConfigurations,
  getDemoKnowledgeCollection,
} from "@/lib/knowledge/demo-data";

const expectedUrls = [
  "https://ppid.bojonegorokab.go.id/dip/berkala",
  "https://ppid.bojonegorokab.go.id/dokumen-publik",
  "https://ppid.bojonegorokab.go.id/berita",
  "https://ppid.bojonegorokab.go.id/permohonan",
  "https://ppid.bojonegorokab.go.id/keberatan",
  "https://ppid.bojonegorokab.go.id/faq-publik",
  "https://ppid.bojonegorokab.go.id/kontak",
  "https://ppid.bojonegorokab.go.id/regulasi",
  "https://ppid.bojonegorokab.go.id/dip/serta-merta",
  "https://ppid.bojonegorokab.go.id/dip/setiap-saat",
  "https://bojonegorokab.go.id/berita",
  "https://bojonegorokab.go.id/profile/sejarah-1",
  "https://bojonegorokab.go.id/profile/geografi-2",
  "https://bojonegorokab.go.id/profile/demografi-3",
  "https://bojonegorokab.go.id/profile/sosialekonomi-4",
  "https://bojonegorokab.go.id/profile/prestasipenghargaan-5",
  "https://bojonegorokab.go.id/kinerja",
  "https://bojonegorokab.go.id/profile/visidanmisi-8",
  "https://bojonegorokab.go.id/profile/legislatif-9",
  "https://bojonegorokab.go.id/profile/daftar-skpd",
  "https://bojonegorokab.go.id/agenda-kabupaten",
  "https://bojonegorokab.go.id/agenda-masyarakat",
];

describe("Bojonegoro knowledge demo data", () => {
  it("contains every requested URL exactly once", () => {
    expect(demoKnowledgeSources.map((source) => source.sourceUrl)).toEqual(expectedUrls);
    expect(new Set(demoKnowledgeSources.map((source) => source.sourceUrl))).toHaveLength(22);
  });

  it("groups the URLs into PPID and portal batch configurations", () => {
    expect(demoScrapeConfigurations).toHaveLength(2);
    expect(demoScrapeConfigurations.map((config) => config.seedUrls.length)).toEqual([10, 12]);
    expect(demoScrapeConfigurations.flatMap((config) => config.seedUrls)).toEqual(expectedUrls);
  });

  it("provides rendered markdown content for the periodic information source", () => {
    const source = demoKnowledgeSources.find((item) => item.id === "ppid-informasi-berkala");
    expect(source?.markdown).toContain("# Daftar Informasi Publik Berkala");
    expect(source?.markdown).toContain("Ringkasan hasil scraping");
  });

  it("provides the scraped FAQ page as markdown", () => {
    const source = demoKnowledgeSources.find((item) => item.id === "ppid-faq");
    expect(source?.markdown).toContain("# FAQ - Frequently Asked Questions");
    expect(source?.markdown).toContain("## Apa itu PPID dan apa fungsinya?");
    expect(source?.markdown).toContain(
      "## Dokumen apa saja yang perlu disiapkan untuk permohonan?",
    );
    expect(source?.markdown).toContain("https://ppid.bojonegorokab.go.id/faq-publik");
  });

  it("filters the fixture by search and type without pagination", () => {
    const result = getDemoKnowledgeCollection({
      search: "geografi",
      type: "web",
      cursor: null,
      limit: 25,
    });
    expect(result.items.map((item) => item.id)).toEqual(["portal-geografi"]);
    expect(result.nextCursor).toBeNull();
    expect(result.filtered).toBe(true);
  });
});
