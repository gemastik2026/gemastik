import type { KnowledgeCollectionPage, KnowledgeCollectionQuery } from "./queries";
import type { KnowledgeProcessingStatus, KnowledgeSourceDetail } from "./types";

export type DemoScrapeConfiguration = {
  id: string;
  name: string;
  operation: "batch_scrape";
  state: "active";
  scheduleCron: string;
  lastRunAt: string;
  nextRunAt: string;
  seedUrls: string[];
  description: string;
};

type DemoSourceSeed = {
  id: string;
  title: string;
  url: string;
  configName: string;
  byteSize: number;
  markdown?: string | undefined;
};

const periodicInformationMarkdown = `# Daftar Informasi Publik Berkala

## Ringkasan hasil scraping

Halaman ini memuat contoh hasil ekstraksi informasi publik yang wajib diumumkan secara berkala oleh Pemerintah Kabupaten Bojonegoro.

### Kelompok informasi

- Profil dan program badan publik
- Ringkasan kinerja dan laporan keuangan
- Informasi pengadaan barang dan jasa
- Informasi regulasi serta kebijakan daerah

> Konten ini merupakan data dummy untuk pratinjau antarmuka sumber pengetahuan.

## Sumber

[PPID Kabupaten Bojonegoro](https://ppid.bojonegorokab.go.id/dip/berkala)
`;

const publicFaqMarkdown = `# FAQ - Frequently Asked Questions

Temukan jawaban atas pertanyaan yang sering diajukan mengenai layanan PPID Kabupaten Bojonegoro.

## Apa itu PPID dan apa fungsinya?

PPID adalah Pejabat Pengelola Informasi dan Dokumentasi yang bertanggung jawab menyimpan, mendokumentasikan, menyediakan, dan melayani informasi pada badan publik. Tugasnya meliputi:

- Mengoordinasikan pengumpulan bahan informasi publik
- Memverifikasi bahan informasi publik
- Melakukan uji konsekuensi terhadap informasi yang dikecualikan
- Menetapkan informasi yang dapat diakses masyarakat
- Menyusun serta memperbarui daftar informasi publik

## Bagaimana cara mengajukan permohonan informasi?

Permohonan dapat diajukan melalui:

1. Formulir online pada situs PPID
2. Kunjungan langsung ke kantor PPID
3. Surat tertulis
4. Email resmi
5. Faksimile

Pemohon perlu menyertakan identitas dan menjelaskan informasi yang diminta secara spesifik.

## Berapa lama waktu pemrosesan permohonan informasi?

Mengacu pada Undang-Undang Nomor 14 Tahun 2008:

- Permohonan lengkap diproses paling lama 10 hari kerja
- Waktu tersebut dapat diperpanjang 7 hari kerja dengan pemberitahuan alasan
- Permohonan yang kompleks dapat memerlukan waktu total hingga 17 hari kerja

Jika informasi tidak dapat diberikan, PPID menyampaikan pemberitahuan tertulis beserta alasannya.

## Kapan saya bisa mengajukan keberatan informasi?

Keberatan dapat diajukan ketika:

- Permohonan informasi ditolak
- Informasi berkala tidak tersedia
- Permohonan tidak ditanggapi
- Tanggapan tidak sesuai dengan informasi yang diminta
- Permohonan tidak dipenuhi
- Biaya yang dikenakan dinilai tidak wajar
- Informasi diberikan melewati batas waktu

## Berapa lama batas waktu pengajuan keberatan?

Keberatan dapat diajukan paling lambat 30 hari kerja sejak tanggapan tertulis PPID diterima atau sejak batas waktu pemberian tanggapan berakhir. Pengajuan ditujukan kepada atasan PPID atau Komisi Informasi.

## Apakah ada biaya untuk memperoleh informasi?

- Informasi berkala dan serta-merta diberikan tanpa biaya
- Informasi setiap saat dapat dikenai biaya penggandaan yang wajar
- Fotokopi mengikuti tarif yang berlaku
- CD/DVD mengikuti biaya media dan penggandaan
- Pengiriman mengikuti biaya pos atau kurir

Rincian biaya diberitahukan sebelum informasi diserahkan.

## Apa saja jenis informasi yang dapat diminta?

Informasi publik dalam UU KIP dikelompokkan menjadi:

- **Informasi Berkala:** disediakan dan diumumkan secara berkala
- **Informasi Serta Merta:** berkaitan dengan ancaman terhadap hajat hidup orang banyak atau ketertiban umum
- **Informasi Setiap Saat:** tersedia di badan publik di luar kategori berkala dan serta-merta
- **Informasi Dikecualikan:** bersifat rahasia berdasarkan undang-undang, kepatutan, dan kepentingan umum

## Bagaimana cara menggunakan website PPID ini?

1. Gunakan navigasi untuk menemukan informasi
2. Buka menu Layanan PPID untuk mengajukan permohonan
3. Buka Daftar Informasi Publik untuk melihat informasi yang tersedia
4. Gunakan menu Dokumen untuk mengunduh formulir dan panduan
5. Hubungi PPID melalui menu Kontak jika membutuhkan bantuan

## Dokumen apa saja yang perlu disiapkan untuk permohonan?

- **Perorangan:** salinan KTP, SIM, atau paspor yang masih berlaku
- **Lembaga:** salinan akta pendirian yang telah disahkan
- **Surat kuasa:** diperlukan bila permohonan diajukan oleh orang lain
- **Formulir permohonan:** telah diisi lengkap dan ditandatangani

Seluruh dokumen harus jelas dan dapat dibaca.

## Tidak menemukan jawaban?

Hubungi PPID Kabupaten Bojonegoro melalui halaman kontak atau ajukan permohonan informasi.

---

Sumber: [FAQ PPID Kabupaten Bojonegoro](https://ppid.bojonegorokab.go.id/faq-publik)
`;

const seeds: DemoSourceSeed[] = [
  {
    id: "ppid-informasi-berkala",
    title: "Daftar Informasi Publik Berkala",
    url: "https://ppid.bojonegorokab.go.id/dip/berkala",
    configName: "PPID Bojonegoro",
    byteSize: 4_812,
    markdown: periodicInformationMarkdown,
  },
  {
    id: "ppid-dokumen-publik",
    title: "Dokumen Publik PPID",
    url: "https://ppid.bojonegorokab.go.id/dokumen-publik",
    configName: "PPID Bojonegoro",
    byteSize: 8_246,
  },
  {
    id: "ppid-berita",
    title: "Berita PPID Bojonegoro",
    url: "https://ppid.bojonegorokab.go.id/berita",
    configName: "PPID Bojonegoro",
    byteSize: 12_904,
  },
  {
    id: "ppid-permohonan",
    title: "Layanan Permohonan Informasi",
    url: "https://ppid.bojonegorokab.go.id/permohonan",
    configName: "PPID Bojonegoro",
    byteSize: 5_318,
  },
  {
    id: "ppid-keberatan",
    title: "Layanan Pengajuan Keberatan",
    url: "https://ppid.bojonegorokab.go.id/keberatan",
    configName: "PPID Bojonegoro",
    byteSize: 4_976,
  },
  {
    id: "ppid-faq",
    title: "FAQ Informasi Publik",
    url: "https://ppid.bojonegorokab.go.id/faq-publik",
    configName: "PPID Bojonegoro",
    byteSize: 7_430,
    markdown: publicFaqMarkdown,
  },
  {
    id: "ppid-kontak",
    title: "Kontak PPID Bojonegoro",
    url: "https://ppid.bojonegorokab.go.id/kontak",
    configName: "PPID Bojonegoro",
    byteSize: 3_126,
  },
  {
    id: "ppid-regulasi",
    title: "Regulasi Keterbukaan Informasi",
    url: "https://ppid.bojonegorokab.go.id/regulasi",
    configName: "PPID Bojonegoro",
    byteSize: 9_882,
  },
  {
    id: "ppid-serta-merta",
    title: "Informasi Publik Serta Merta",
    url: "https://ppid.bojonegorokab.go.id/dip/serta-merta",
    configName: "PPID Bojonegoro",
    byteSize: 4_215,
  },
  {
    id: "ppid-setiap-saat",
    title: "Informasi Publik Setiap Saat",
    url: "https://ppid.bojonegorokab.go.id/dip/setiap-saat",
    configName: "PPID Bojonegoro",
    byteSize: 5_764,
  },
  {
    id: "portal-berita",
    title: "Berita Kabupaten Bojonegoro",
    url: "https://bojonegorokab.go.id/berita",
    configName: "Portal Kabupaten Bojonegoro",
    byteSize: 18_632,
  },
  {
    id: "portal-sejarah",
    title: "Sejarah Kabupaten Bojonegoro",
    url: "https://bojonegorokab.go.id/profile/sejarah-1",
    configName: "Portal Kabupaten Bojonegoro",
    byteSize: 6_094,
  },
  {
    id: "portal-geografi",
    title: "Geografi Kabupaten Bojonegoro",
    url: "https://bojonegorokab.go.id/profile/geografi-2",
    configName: "Portal Kabupaten Bojonegoro",
    byteSize: 5_874,
  },
  {
    id: "portal-demografi",
    title: "Demografi Kabupaten Bojonegoro",
    url: "https://bojonegorokab.go.id/profile/demografi-3",
    configName: "Portal Kabupaten Bojonegoro",
    byteSize: 6_318,
  },
  {
    id: "portal-sosial-ekonomi",
    title: "Sosial Ekonomi Kabupaten Bojonegoro",
    url: "https://bojonegorokab.go.id/profile/sosialekonomi-4",
    configName: "Portal Kabupaten Bojonegoro",
    byteSize: 7_502,
  },
  {
    id: "portal-prestasi",
    title: "Prestasi dan Penghargaan",
    url: "https://bojonegorokab.go.id/profile/prestasipenghargaan-5",
    configName: "Portal Kabupaten Bojonegoro",
    byteSize: 8_148,
  },
  {
    id: "portal-kinerja",
    title: "Kinerja Pemerintah Kabupaten",
    url: "https://bojonegorokab.go.id/kinerja",
    configName: "Portal Kabupaten Bojonegoro",
    byteSize: 10_822,
  },
  {
    id: "portal-visi-misi",
    title: "Visi dan Misi Kabupaten Bojonegoro",
    url: "https://bojonegorokab.go.id/profile/visidanmisi-8",
    configName: "Portal Kabupaten Bojonegoro",
    byteSize: 4_660,
  },
  {
    id: "portal-legislatif",
    title: "Legislatif Kabupaten Bojonegoro",
    url: "https://bojonegorokab.go.id/profile/legislatif-9",
    configName: "Portal Kabupaten Bojonegoro",
    byteSize: 5_214,
  },
  {
    id: "portal-skpd",
    title: "Daftar Perangkat Daerah",
    url: "https://bojonegorokab.go.id/profile/daftar-skpd",
    configName: "Portal Kabupaten Bojonegoro",
    byteSize: 11_340,
  },
  {
    id: "portal-agenda-kabupaten",
    title: "Agenda Kabupaten",
    url: "https://bojonegorokab.go.id/agenda-kabupaten",
    configName: "Portal Kabupaten Bojonegoro",
    byteSize: 6_786,
  },
  {
    id: "portal-agenda-masyarakat",
    title: "Agenda Masyarakat",
    url: "https://bojonegorokab.go.id/agenda-masyarakat",
    configName: "Portal Kabupaten Bojonegoro",
    byteSize: 6_128,
  },
];

export const demoKnowledgeSources: KnowledgeSourceDetail[] = seeds.map((seed, index) => {
  const common = {
    id: seed.id,
    title: seed.title,
    kind: "web" as const,
    status: "ready" as const,
    updatedAt: new Date(Date.UTC(2026, 6, 29, 2, 15 - index)).toISOString(),
    mimeType: "text/markdown",
    byteSize: seed.byteSize,
    sourceUrl: seed.url,
    errorCode: null,
    errorMessage: null,
    isActive: true,
    editVersion: 1,
    latestRevisionId: null,
    activeRevisionId: null,
    latestRevision: null,
    activeRevision: null,
    latestJob: null,
    reviewAvailable: false,
    scrapingConfigName: seed.configName,
  };
  return seed.markdown === undefined
    ? { ...common, contentState: "content_unavailable" as const, markdown: null }
    : { ...common, contentState: "available" as const, markdown: seed.markdown };
});

export const demoScrapeConfigurations: DemoScrapeConfiguration[] = [
  {
    id: "demo-ppid-bojonegoro",
    name: "PPID Bojonegoro",
    operation: "batch_scrape",
    state: "active",
    scheduleCron: "0 2 * * *",
    lastRunAt: "2026-07-29T02:00:00.000Z",
    nextRunAt: "2026-07-30T02:00:00.000Z",
    seedUrls: seeds.slice(0, 10).map((seed) => seed.url),
    description: "Informasi publik, layanan PPID, regulasi, berita, dan kontak.",
  },
  {
    id: "demo-portal-kabupaten",
    name: "Portal Kabupaten Bojonegoro",
    operation: "batch_scrape",
    state: "active",
    scheduleCron: "0 3 * * 1",
    lastRunAt: "2026-07-27T03:00:00.000Z",
    nextRunAt: "2026-08-03T03:00:00.000Z",
    seedUrls: seeds.slice(10).map((seed) => seed.url),
    description: "Berita, profil daerah, kinerja, perangkat daerah, dan agenda.",
  },
];

const emptyStatusCounts: Record<KnowledgeProcessingStatus, number> = {
  uploaded: 0,
  parsing: 0,
  awaiting_review: 0,
  rejected: 0,
  approved: 0,
  indexing: 0,
  ready: demoKnowledgeSources.length,
  parse_failed: 0,
  index_failed: 0,
  pending: 0,
  processing: 0,
  failed: 0,
  superseded: 0,
};

export function getDemoKnowledgeCollection(
  query: KnowledgeCollectionQuery,
): KnowledgeCollectionPage {
  const normalizedSearch = query.search?.trim().toLocaleLowerCase("id-ID");
  const items = demoKnowledgeSources
    .filter((source) => {
      if (query.type && source.kind !== query.type) return false;
      if (query.status && source.status !== query.status) return false;
      if (!normalizedSearch) return true;
      return `${source.title} ${String(source.sourceUrl)}`
        .toLocaleLowerCase("id-ID")
        .includes(normalizedSearch);
    })
    .map((source) => ({
      ...source,
      owner: {
        ownerScope: "platform" as const,
        institutionId: null,
        institutionSlug: null,
        institutionName: null,
        institutionStatus: null,
      },
    }));

  return {
    items,
    previousCursor: null,
    nextCursor: null,
    hasActiveJobs: false,
    filtered: Boolean(query.search || query.type || query.status),
    statusCounts: emptyStatusCounts,
    totalCount: items.length,
  };
}

export function getDemoKnowledgeSource(sourceId: string): KnowledgeSourceDetail | null {
  return demoKnowledgeSources.find((source) => source.id === sourceId) ?? null;
}
