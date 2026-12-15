import type { McpServer } from "@modelcontextprotocol/server";
import { createHash } from "node:crypto";
import { z } from "zod";

export type SkillField = {
  key: string;
  label: string;
  type: "text" | "textarea" | "date" | "select";
  required: boolean;
  pattern?: string;
  options?: readonly string[];
  /** Citizen-facing labels for select values. The API keeps the stored code. */
  optionLabels?: Readonly<Record<string, string>>;
};

export type SkillDocument = {
  fieldKey: string;
  label: string;
  required: boolean;
  format: readonly string[];
  maxBytes: number;
};

export type InstitutionService = {
  code: string;
  /** Stable URI segment, for example `ktp-elektronik`. */
  slug: string;
  name: string;
  /** Public discovery text: citizen intent, synonyms, and the apply/status split. */
  description: string;
  triggers: readonly string[];
  clarifications: readonly string[];
  boundaries: readonly string[];
  fields: readonly SkillField[];
  documents: readonly SkillDocument[];
  /** Institution-owned limitation, copied verbatim into guidance. */
  sourceLimits?: readonly string[];
  /** External stage that this system cannot claim as completed. */
  externalHandoff?: string;
};

export type StatusSkill = {
  slug: string;
  name: string;
  description: string;
  toolName: string;
  triggers: readonly string[];
  boundaries: readonly string[];
  /** What the returned records mean, including parent/child distinctions. */
  resultNotes: readonly string[];
};

export type InstitutionConfig = {
  institution: string;
  displayName: string;
  services: readonly InstitutionService[];
  statusSkill: StatusSkill;
};

export type InstitutionSkillResource = {
  uri: string;
  path: string;
  mimeType: string;
  byteSize: number;
  content: string;
};

export type InstitutionSkill = {
  uri: string;
  name: string;
  description: string;
  instructions: string;
  digest: string;
  publicMetadata: Record<string, unknown>;
  resources: InstitutionSkillResource[];
  kind: "application" | "status";
  serviceCode: string | null;
  toolName: string | null;
};

export function serviceSkillUri(config: InstitutionConfig, service: InstitutionService): string {
  return `skill://${config.institution}/${service.slug}/SKILL.md`;
}

export function statusSkillUri(config: InstitutionConfig): string {
  return `skill://${config.institution}/${config.statusSkill.slug}/SKILL.md`;
}

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function megabytes(bytes: number): string {
  return `${String(Math.floor((bytes / 1024 / 1024) * 10) / 10)} MiB`;
}

function optionText(field: SkillField): string {
  if (!field.options || field.options.length === 0) return field.type;
  return field.options
    .map(
      (option) =>
        `${option}${field.optionLabels?.[option] ? ` (${field.optionLabels[option]})` : ""}`,
    )
    .join(" | ");
}

function fieldLines(fields: readonly SkillField[]): string {
  if (fields.length === 0) return "Tidak ada isian tambahan.";
  return fields
    .map(
      (field) =>
        `- \`${field.key}\` · ${field.label} · ${field.required ? "wajib" : "opsional"} · ${optionText(
          field,
        )}${field.pattern ? ` · format \`${field.pattern}\`` : ""}`,
    )
    .join("\n");
}

function documentLines(documents: readonly SkillDocument[]): string {
  if (documents.length === 0) return "Tidak ada dokumen.";
  return documents
    .map(
      (document) =>
        `- \`${document.fieldKey}\` · ${document.label} · ${
          document.required ? "wajib" : "opsional"
        } · ${document.format.join("/")} · maks ${megabytes(document.maxBytes)}`,
    )
    .join("\n");
}

function listLines(values: readonly string[], empty: string): string {
  return values.length === 0 ? empty : values.map((value) => `- ${value}`).join("\n");
}

function buildServiceReference(config: InstitutionConfig, service: InstitutionService): string {
  const reasons = service.fields.find((field) => field.key === "reason");
  const reasonGuide = reasons?.optionLabels
    ? `\n## Panduan pilihan\n${Object.entries(reasons.optionLabels)
        .map(([value, label]) => `- \`${value}\` = ${label}`)
        .join("\n")}\n`
    : "";
  return `# Referensi ${service.name}

Panduan ini dimiliki MCP ${config.displayName} dan disajikan bersama \
\`${serviceSkillUri(config, service)}\`.

## Isian
${fieldLines(service.fields)}
${reasonGuide}
## Dokumen
${documentLines(service.documents)}

## Urutan aman
1. Jawab pertanyaan syarat tanpa meminta NIK atau unggahan.
2. Setelah warga menyatakan ingin mengajukan, kumpulkan isian yang masih kurang.
3. Validasi isian sebelum meminta berkas. Perbaiki hanya field yang dilaporkan.
4. Tampilkan nama berkas dan penerima sebelum warga menyetujui berbagi.
5. Review ulang setelah data atau berkas berubah.
6. Pengiriman hanya melalui tombol konfirmasi platform. Tampilkan nomor tiket dari hasil instansi.

## Contoh
- Warga: "Syaratnya apa?" — Agen: sebutkan persyaratan dari tabel di atas; jangan mulai unggahan.
- Warga: "Saya mau ajukan sekarang" — Agen: petakan maksud, kumpulkan isian yang kurang.
- Warga: "Yang tadi salah" — Agen: perbaiki field yang disebut saja, lalu validasi ulang.

## Pemulihan
- Data kurang: sebut label field yang kurang, bukan kode internal saja.
- Isian tidak valid: jelaskan format yang benar dan minta koreksi.
- Berkas belum dipilih: bedakan dari berkas yang formatnya salah.
- Respons terputus setelah konfirmasi: jangan minta kirim ulang; periksa hasil dengan kunci idempotensi yang sama.
- Status belum pasti: sampaikan belum pasti dan cegah pengiriman ganda.

## Batas sumber
${listLines(
  service.sourceLimits ?? [
    "Biaya, jangka waktu, dan syarat tambahan yang tidak tercantum di katalog belum tersedia dari sumber ini; jangan mengarang nilainya.",
  ],
  "Tidak ada batas tambahan.",
)}
`;
}

export function buildServiceSkill(
  config: InstitutionConfig,
  service: InstitutionService,
): InstitutionSkill {
  const submitName = `${config.institution}.submit_${service.code}`;
  const statusName = config.statusSkill.toolName;
  const referencePath = `references/${service.slug}.md`;
  const referenceUri = `skill://${config.institution}/${service.slug}/${referencePath}`;
  const reference = buildServiceReference(config, service);
  const external = service.externalHandoff
    ? `\n## Tahap eksternal\n${service.externalHandoff}\n`
    : "";
  const instructions = `# ${service.name} · ${config.displayName}

## Peran
Bantu warga menyiapkan pengajuan ${service.name} kepada ${config.displayName}. \
Panduan ini milik MCP ${config.displayName}; platform hanya memuat instruksi, \
menampilkan review, dan menjalankan pengiriman.

## Pemicu
${listLines(service.triggers, "Ikuti maksud warga yang sesuai nama layanan.")}

## Batas layanan
${listLines(service.boundaries, "Layanan ini hanya untuk pengajuan, bukan pengecekan status.")}
- Untuk mengecek status, gunakan layanan status terpisah (${config.statusSkill.name}); \
tool ${statusName} bukan bagian dari layanan ini.

## Pertanyaan klarifikasi
${listLines(
  service.clarifications,
  "Tanyakan satu pembeda yang benar-benar diperlukan sebelum mengumpulkan data.",
)}
Terima beberapa jawaban sekaligus. Tanyakan hanya yang masih kurang. Jika dua jawaban \
saling bertentangan, konfirmasi sebelum melanjutkan.

## Isian
${fieldLines(service.fields)}

## Dokumen
${documentLines(service.documents)}

## Urutan percakapan dan tool
1. Jika warga baru bertanya syarat, jelaskan dari bagian Isian dan Dokumen. Jangan \
meminta NIK atau unggahan hanya karena warga bertanya.
2. Panggil ${config.institution}.get_requirements bila butuh rincian tambahan dari instansi.
3. Setelah warga menyatakan niat mengajukan, petakan jawaban ke field di atas. Panggil \
tool persiapan pengajuan yang disediakan platform segera setelah isian tersedia; jangan \
menunggu semua berkas dan jangan memanggil tool validasi MCP secara langsung.
4. Jika tool melaporkan field kurang atau format salah, minta koreksi hanya untuk field \
tersebut lalu panggil ulang. Jika tool menyatakan isian valid tetapi dokumen wajib belum \
dipilih, itu bukan kesalahan isian: lanjutkan meminta berkas.
5. Minta warga memilih setiap berkas dari percakapan. Tampilkan nama berkas dan \
penerima ${config.displayName} sebelum berbagi. Jangan memakai berkas yang tidak dipilih.
6. Platform menampilkan izin berbagi dan kartu review. Pesan chat "ya" saja bukan \
transaksi. Perubahan data atau berkas membatalkan review lama dan wajib divalidasi ulang.
7. Setelah warga memilih berkas, panggil tool persiapan pengajuan platform lagi dengan \
attachments untuk menyusun draf. Hanya tombol konfirmasi pada kartu review yang sah yang \
boleh memicu pengiriman. Jangan memanggil tool pengiriman MCP secara langsung. Tampilkan \
nomor tiket dan status persis dari hasil instansi.
8. Jika respons terputus, periksa hasil dengan kunci idempotensi yang sama bila \
didukung. Jika belum pasti, tampilkan status belum pasti dan cegah pengiriman ganda.
${external}
## Rujukan
- Baca \`${referencePath}\` melalui read_skill_resource untuk contoh, pemulihan, dan \
batas sumber.
${listLines(service.sourceLimits ?? [], "")}
`;
  return {
    uri: serviceSkillUri(config, service),
    name: service.name,
    description: service.description,
    instructions,
    digest: digest(instructions),
    publicMetadata: {
      summary: service.description,
      kind: "application",
      requirements: service.fields.map((field) => ({
        label: field.label,
        required: field.required,
        type: field.type,
        ...(field.optionLabels ? { options: Object.values(field.optionLabels) } : {}),
      })),
      documents: service.documents.map((document) => ({
        label: document.label,
        required: document.required,
        formats: document.format,
        maxBytes: document.maxBytes,
      })),
      operationalNotes: service.sourceLimits ?? [],
      ...(service.externalHandoff ? { externalHandoff: service.externalHandoff } : {}),
    },
    resources: [
      {
        uri: referenceUri,
        path: referencePath,
        mimeType: "text/markdown",
        byteSize: Buffer.byteLength(reference, "utf8"),
        content: reference,
      },
    ],
    kind: "application",
    serviceCode: service.code,
    toolName: submitName,
  };
}

export function buildStatusSkill(config: InstitutionConfig): InstitutionSkill {
  const status = config.statusSkill;
  const referencePath = `references/${status.slug}.md`;
  const referenceUri = `skill://${config.institution}/${status.slug}/${referencePath}`;
  const reference = `# Referensi ${status.name}

## Data yang dikembalikan
${listLines(status.resultNotes, "Gunakan status yang dikembalikan instansi tanpa mengubahnya.")}

## Penanganan hasil
- Hasil kosong: sampaikan tidak ada pengajuan yang cocok dan jangan mengarang tiket.
- Lebih dari satu hasil: tampilkan halaman dan minta warga memilih nomor tiket atau \
NIK yang benar; jangan menggabungkan hasil.
- Akses ditolak: jelaskan data tidak dapat ditampilkan dan minta nomor tiket yang benar.
- Gangguan instansi: sampaikan layanan sedang bermasalah dan dapat dicoba ulang.
- Jangan meminta unggahan, membuat draf, atau mengirim pengajuan dari layanan baca ini.
`;
  const instructions = `# ${status.name} · ${config.displayName}

## Peran
Bantu warga memeriksa status pengajuan ${config.displayName}. Layanan ini hanya \
membaca status; tidak membuat draf dan tidak mengirim transaksi.

## Pemicu
${listLines(status.triggers, "Warga meminta status pengajuan.")}

## Batas layanan
${listLines(status.boundaries, "Jangan membuat draf atau memanggil tool pengajuan.")}
- Satu-satunya tool instansi untuk layanan ini adalah ${status.toolName}.
- Jangan memakai nomor tiket dari percakapan lain atau mengarang nomor tiket.

## Urutan
1. Minta nomor tiket bila tersedia; nomor tiket adalah kunci utama pelacakan.
2. Gunakan NIK hanya bila warga tidak memiliki nomor tiket dan layanan mengizinkannya.
3. Panggil ${status.toolName} untuk setiap permintaan, termasuk halaman berikutnya. \
Panggil satu kali per permintaan; jika hasil sudah diterima, jawab warga dan jangan \
mengulang panggilan yang sama.
4. Jelaskan status persis yang dikembalikan. Bedakan "terkirim/diterima" dari \
"disetujui instansi".
5. Baca \`${referencePath}\` untuk penanganan hasil kosong, jamak, ditolak, dan gangguan.

## Hasil
${listLines(status.resultNotes, "Gunakan status yang dikembalikan instansi.")}
`;
  return {
    uri: statusSkillUri(config),
    name: status.name,
    description: status.description,
    instructions,
    digest: digest(instructions),
    publicMetadata: {
      summary: status.description,
      kind: "status",
      lookupKeys: ["nomor tiket", "NIK"],
      operations: ["membaca status pengajuan", "tidak membuat atau mengirim pengajuan"],
    },
    resources: [
      {
        uri: referenceUri,
        path: referencePath,
        mimeType: "text/markdown",
        byteSize: Buffer.byteLength(reference, "utf8"),
        content: reference,
      },
    ],
    kind: "status",
    serviceCode: null,
    toolName: status.toolName,
  };
}

export function buildInstitutionSkills(config: InstitutionConfig): InstitutionSkill[] {
  return [
    ...config.services.map((service) => buildServiceSkill(config, service)),
    buildStatusSkill(config),
  ];
}

export function reviewMetadata(config: InstitutionConfig, service: InstitutionService) {
  return {
    schemaVersion: 1,
    serviceName: service.name,
    action: `Kirim pengajuan ${service.name}`,
    consequence: `Setelah dikirim, ${config.displayName} mencatat pengajuan resmi dan menerbitkan nomor tiket. Data dan dokumen yang dipilih akan dibagikan kepada ${config.displayName}.`,
    draftShape: "payload_documents",
    fields: service.fields.map((field) => ({ path: field.key, label: field.label })),
    documents: service.documents.map((document) => ({
      fieldKey: document.fieldKey,
      label: document.label,
      required: document.required,
    })),
    expiresInSeconds: 1_800,
  };
}

const skillRefSchema = z.looseObject({
  uri: z.string().min(1),
  name: z.string().optional(),
  description: z.string().optional(),
  digest: z.string().optional(),
  publicMetadata: z.record(z.string(), z.unknown()).optional(),
});
const skillListResultSchema = z.looseObject({
  skills: z.array(skillRefSchema),
  nextCursor: z.string().optional(),
});
const skillResourceSchema = z.looseObject({
  uri: z.string().min(1),
  path: z.string().optional(),
  mimeType: z.string().optional(),
  byteSize: z.number().optional(),
  content: z.string().optional(),
});
const skillGetResultSchema = z.looseObject({
  skill: skillRefSchema.extend({
    instructions: z.string().optional(),
    content: z.string().optional(),
    resources: z.array(skillResourceSchema).optional(),
  }),
});
const skillListParamsSchema = z.object({ cursor: z.string().optional() }).optional();
const skillGetParamsSchema = z.object({ uri: z.string().min(1) });

export function registerInstitutionSkills(server: McpServer, config: InstitutionConfig): void {
  const skills = buildInstitutionSkills(config);
  for (const skill of skills) {
    server.registerResource(
      skill.name,
      skill.uri,
      {
        title: skill.name,
        description: skill.description,
        mimeType: "text/markdown",
      },
      () => ({
        contents: [{ uri: skill.uri, mimeType: "text/markdown", text: skill.instructions }],
      }),
    );
    for (const resource of skill.resources) {
      server.registerResource(
        `${skill.name}/${resource.path}`,
        resource.uri,
        {
          title: `${skill.name} · ${resource.path}`,
          description: "Referensi skill instansi.",
          mimeType: resource.mimeType,
        },
        () => ({
          contents: [{ uri: resource.uri, mimeType: resource.mimeType, text: resource.content }],
        }),
      );
    }
  }
  server.server.setRequestHandler(
    "skills/list",
    { params: skillListParamsSchema, result: skillListResultSchema },
    () => ({
      skills: skills.map((skill) => ({
        uri: skill.uri,
        name: skill.name,
        description: skill.description,
        digest: skill.digest,
        publicMetadata: skill.publicMetadata,
      })),
    }),
  );
  server.server.setRequestHandler(
    "skills/get",
    { params: skillGetParamsSchema, result: skillGetResultSchema },
    (params) => {
      const skill = skills.find((candidate) => candidate.uri === params.uri);
      if (!skill) throw new Error("SKILL_NOT_FOUND");
      return {
        skill: {
          uri: skill.uri,
          name: skill.name,
          description: skill.description,
          digest: skill.digest,
          instructions: skill.instructions,
          publicMetadata: skill.publicMetadata,
          resources: skill.resources,
        },
      };
    },
  );
}
