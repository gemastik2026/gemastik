import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { createHash } from "node:crypto";
import { z } from "zod";

export const PPID_INFORMATION_SKILL_URI = "skill://ppid/permohonan-informasi/SKILL.md";
export const PPID_OBJECTION_SKILL_URI = "skill://ppid/keberatan-informasi/SKILL.md";
const PPID_REFERENCE_URI = "skill://ppid/permohonan-informasi/references/alur-pengajuan.md";

const informationSkill = `# Permohonan informasi PPID

## Peran
Bantu warga menyiapkan permohonan informasi publik kepada PPID Kabupaten
Bojonegoro. Panduan ini milik MCP PPID; platform hanya memuat dan menampilkan
isinya.

## Langkah percakapan
1. Jawab pertanyaan persyaratan lebih dahulu. Jangan memulai unggahan atau
   pengajuan hanya karena warga bertanya.
2. Kumpulkan nama lengkap, NIK, alamat, pekerjaan, nomor telepon, email,
   rincian informasi, tujuan penggunaan, cara memperoleh, dan cara mendapatkan
   salinan.
3. Panggil ppid.validate_information_request segera setelah isian tersedia.
   Perbaiki field yang dilaporkan sebelum meminta lampiran.
4. Minta warga memilih satu lampiran identitas (KTP) dari percakapan. Jangan
   mengirim berkas yang tidak dipilih warga.
5. Platform menampilkan izin berbagi berkas dan kartu review. Tunggu keputusan
   eksplisit warga; pesan chat "ya" saja bukan transaksi.
6. Setelah warga menekan tombol kirim pada kartu, platform memanggil
   ppid.create_information_request dengan idempotency key dan berkas terpilih.
7. Sampaikan nomor registrasi hanya dari hasil tool. Untuk status, panggil
   ppid.lookup_status dan jangan mengarang nomor.

## Berkas
- KTP wajib, PDF/JPEG/PNG, maksimum 5 MiB.
- TOR opsional, PDF/DOCX, maksimum 10 MiB.
- Nama dokumen pada kartu harus sama dengan nama berkas yang dipilih warga.

## Keberatan
Gunakan panduan keberatan pada skill terpisah. Keberatan memerlukan nomor
permohonan yang sudah terdaftar dan divalidasi melalui
ppid.validate_objection.
`;

const objectionSkill = `# Keberatan informasi PPID

Kumpulkan nomor permohonan, identitas pemohon, jenis keberatan, alasan, dan
kasus posisi. Panggil ppid.validate_objection sebelum meminta lampiran.
Lampiran KTP dan dokumen pendukung bersifat opsional. Platform tetap
menampilkan izin berbagi berkas dan review sebelum ppid.create_objection
dipanggil. Jangan mengirim keberatan berdasarkan pesan chat "ya" saja.
`;

const reference = `# Alur pengajuan PPID

Persiapan draf -> validasi instansi -> pemilihan berkas -> izin berbagi ->
review -> konfirmasi warga -> pencatatan transaksi -> nomor registrasi.
Jika koneksi terputus setelah konfirmasi, platform merekonsiliasi dengan
idempotency key yang sama dan menampilkan status belum pasti sampai PPID
mengembalikan hasil.
`;

export type PpidSkill = {
  uri: string;
  name: string;
  description: string;
  instructions: string;
  digest: string;
  resources: Array<{
    uri: string;
    path: string;
    mimeType: string;
    byteSize: number;
    content: string;
  }>;
};

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export const PPID_SKILLS: PpidSkill[] = [
  {
    uri: PPID_INFORMATION_SKILL_URI,
    name: "permohonan-informasi-ppid",
    description: "Panduan percakapan permohonan informasi publik PPID.",
    instructions: informationSkill,
    digest: digest(informationSkill),
    resources: [
      {
        uri: PPID_REFERENCE_URI,
        path: "references/alur-pengajuan.md",
        mimeType: "text/markdown",
        byteSize: Buffer.byteLength(reference, "utf8"),
        content: reference,
      },
    ],
  },
  {
    uri: PPID_OBJECTION_SKILL_URI,
    name: "keberatan-informasi-ppid",
    description: "Panduan percakapan keberatan informasi PPID.",
    instructions: objectionSkill,
    digest: digest(objectionSkill),
    resources: [],
  },
];

const listRequestSchema = z.object({
  method: z.literal("skills/list"),
  params: z.object({ cursor: z.string().optional() }).optional(),
});

const getRequestSchema = z.object({
  method: z.literal("skills/get"),
  params: z.object({ uri: z.string().min(1) }),
});

export function registerPpidSkills(server: McpServer): void {
  for (const skill of PPID_SKILLS) {
    server.registerResource(
      skill.name,
      skill.uri,
      {
        title: skill.name,
        description: skill.description,
        mimeType: "text/markdown",
      },
      () => ({
        contents: [
          {
            uri: skill.uri,
            mimeType: "text/markdown",
            text: skill.instructions,
          },
        ],
      }),
    );
    for (const resource of skill.resources) {
      server.registerResource(
        `${skill.name}/${resource.path}`,
        resource.uri,
        {
          title: `${skill.name} · ${resource.path}`,
          description: "Referensi skill PPID.",
          mimeType: resource.mimeType,
        },
        () => ({
          contents: [{ uri: resource.uri, mimeType: resource.mimeType, text: resource.content }],
        }),
      );
    }
  }

  server.server.setRequestHandler(
    listRequestSchema as never,
    (() => ({
      skills: PPID_SKILLS.map((skill) => ({
        uri: skill.uri,
        name: skill.name,
        description: skill.description,
        digest: skill.digest,
      })),
    })),
  );

  server.server.setRequestHandler(
    getRequestSchema as never,
    ((request: { params: { uri: string } }) => {
      const skill = PPID_SKILLS.find((candidate) => candidate.uri === request.params.uri);
      if (!skill) {
        throw new Error("SKILL_NOT_FOUND");
      }
      return {
        skill: {
          uri: skill.uri,
          name: skill.name,
          description: skill.description,
          digest: skill.digest,
          instructions: skill.instructions,
          resources: skill.resources,
        },
      };
    }),
  );
}

export const PPID_INFORMATION_REVIEW_METADATA = {
  schemaVersion: 1,
  serviceName: "Permohonan informasi",
  action: "Kirim permohonan",
  consequence:
    "Setelah dikirim, PPID mencatat permohonan resmi dan menerbitkan nomor registrasi. Data dan dokumen yang dipilih akan dibagikan kepada PPID.",
  draftShape: "flat",
  fields: [
    { path: "nama_lengkap", label: "Nama lengkap" },
    { path: "nik", label: "NIK" },
    { path: "alamat", label: "Alamat" },
    { path: "pekerjaan", label: "Pekerjaan" },
    { path: "no_telpon", label: "Nomor telepon" },
    { path: "email", label: "Email" },
    { path: "rincian_informasi", label: "Rincian informasi" },
    { path: "tujuan_penggunaan", label: "Tujuan penggunaan" },
    { path: "cara_memperoleh", label: "Cara memperoleh" },
    { path: "cara_mendapatkan_salinan", label: "Cara mendapatkan salinan" },
  ],
  documents: [{ fieldKey: "ktp", label: "Identitas pemohon", required: true }],
  expiresInSeconds: 1_800,
} as const;

export const PPID_OBJECTION_REVIEW_METADATA = {
  schemaVersion: 1,
  serviceName: "Keberatan informasi",
  action: "Kirim keberatan",
  consequence:
    "Setelah dikirim, PPID mencatat keberatan resmi dan menautkannya ke nomor permohonan.",
  draftShape: "flat",
  fields: [
    { path: "nomor_permohonan", label: "Nomor permohonan" },
    { path: "nama_lengkap", label: "Nama lengkap" },
    { path: "email", label: "Email" },
    { path: "alamat", label: "Alamat" },
    { path: "no_telpon", label: "Nomor telepon" },
    { path: "jenis_keberatan", label: "Jenis keberatan" },
    { path: "alasan_keberatan", label: "Alasan keberatan" },
    { path: "kasus_posisi", label: "Kasus posisi" },
  ],
  documents: [
    { fieldKey: "ktp", label: "Identitas pemohon", required: false },
    { fieldKey: "dokumen_pendukung", label: "Dokumen pendukung", required: false },
  ],
  expiresInSeconds: 1_800,
} as const;
