import type { McpServer } from "@modelcontextprotocol/server";
import { createHash } from "node:crypto";
import { z } from "zod";

export const PPID_INFORMATION_SKILL_URI = "skill://ppid/permohonan-informasi/SKILL.md";
export const PPID_OBJECTION_SKILL_URI = "skill://ppid/keberatan-informasi/SKILL.md";
export const PPID_STATUS_SKILL_URI = "skill://ppid/status-ppid/SKILL.md";
const PPID_INFORMATION_REFERENCE_URI =
  "skill://ppid/permohonan-informasi/references/alur-pengajuan.md";
const PPID_OBJECTION_REFERENCE_URI =
  "skill://ppid/keberatan-informasi/references/alur-keberatan.md";
const PPID_STATUS_REFERENCE_URI = "skill://ppid/status-ppid/references/pelacakan.md";

const informationSkill = `# Permohonan Informasi PPID

## Peran
Bantu warga menyiapkan permohonan informasi publik kepada PPID Kabupaten
Bojonegoro. Panduan ini milik MCP PPID; platform hanya memuat dan menampilkan
isinya.

## Pemicu
- Mau mengajukan permohonan informasi resmi
- Ingin meminta salinan laporan anggaran atau dokumen resmi melalui PPID
- Menanyakan syarat permohonan informasi PPID

## Batas layanan
- Untuk mencari dokumen yang sudah dipublikasikan, gunakan alur pengetahuan
  (knowledge_search) yang tersedia di platform. Jangan menganggap layanan ini
  sebagai pencarian arsip atau statistik.
- Layanan ini untuk pengajuan permohonan, bukan pengecekan status. Status
  ditangani layanan status PPID terpisah.
- Tawarkan pengajuan resmi hanya jika maksud warga mendukung pengajuan dan
  layanan tersedia di katalog.
- Jangan meminta unggahan atau memulai pengajuan hanya karena warga bertanya.

## Langkah percakapan
1. Jawab pertanyaan persyaratan lebih dahulu. Jangan memulai unggahan atau
   pengajuan hanya karena warga bertanya.
2. Setelah warga menyatakan niat mengajukan, kumpulkan nama lengkap, NIK,
   alamat, pekerjaan, nomor telepon, email, rincian informasi, tujuan penggunaan,
   cara memperoleh, dan cara mendapatkan salinan.
3. Petakan cara memperoleh ke \`melihat_membaca\`, \`mendengarkan\`, atau
   \`salinan\`; petakan cara mendapatkan salinan ke \`ambil_langsung\`, \`email\`,
   \`pos\`, atau \`kurir\`.
4. Panggil tool persiapan permohonan platform (submit_ppid_information_request)
   segera setelah isian tersedia. Jangan memanggil validator MCP secara langsung.
   Jika tool melaporkan field kurang atau salah, perbaiki sebelum meminta lampiran.
   Jika isian valid tetapi KTP belum dipilih, lanjutkan meminta lampiran.
5. Minta warga memilih satu lampiran identitas (KTP) dari percakapan. Jangan
   mengirim berkas yang tidak dipilih warga.
6. Platform menampilkan izin berbagi berkas dan kartu review. Tunggu keputusan
   eksplisit warga; pesan chat "ya" saja bukan transaksi.
7. Setelah warga menekan tombol kirim pada kartu, platform memanggil
   ppid.create_information_request dengan idempotency key dan berkas terpilih.
8. Sampaikan nomor registrasi hanya dari hasil tool. Untuk status, layanan status
   PPID ditawarkan terpisah.

## Isian
- nama_lengkap · Nama lengkap · wajib
- nik · NIK · wajib · 16 digit
- alamat · Alamat · wajib
- pekerjaan · Pekerjaan · wajib
- no_telpon · Nomor telepon · wajib · 8-15 digit
- email · Email · wajib
- rincian_informasi · Rincian informasi · wajib
- tujuan_penggunaan · Tujuan penggunaan · wajib
- cara_memperoleh · Cara memperoleh · wajib · melihat_membaca | mendengarkan | salinan
- cara_mendapatkan_salinan · Cara mendapatkan salinan · wajib · ambil_langsung | email | pos | kurir

## Berkas
- KTP wajib, PDF/JPEG/PNG, maksimum 5 MiB.
- TOR dalam PDF/DOCX maksimum 10 MiB wajib untuk tujuan seperti penelitian, pengumpulan data, dan tugas akhir.
- Nama dokumen pada kartu harus sama dengan nama berkas yang dipilih warga.

## Pemulihan
- Data kurang: sebut label field yang kurang.
- Format salah: jelaskan format yang benar dan minta koreksi.
- Berkas belum dipilih: bedakan dari berkas yang formatnya salah.
- Respons terputus setelah konfirmasi: jangan minta kirim ulang; periksa hasil dengan
  kunci idempotensi yang sama.

## Rujukan
Baca \`references/alur-pengajuan.md\` untuk alur, review, dan batas sumber.
`;

const objectionSkill = `# Keberatan Informasi PPID

## Peran
Bantu warga menyiapkan keberatan atas permohonan informasi PPID yang sudah ada.
Panduan ini milik MCP PPID.

## Pemicu
- Permintaan informasi saya tidak ditanggapi
- Permohonan saya ditolak atau ditanggapi tidak sesuai
- Ingin mengajukan keberatan informasi

## Batas layanan
- Keberatan memerlukan nomor permohonan induk yang sudah terdaftar.
- Jangan membuat keberatan tanpa memeriksa nomor permohonan.
- Layanan ini untuk keberatan, bukan pengecekan status. Status ditangani layanan
  status PPID terpisah.

## Langkah percakapan
1. Periksa nomor permohonan yang disebut warga. Minta nomor bila belum ada.
2. Konfirmasi jenis keberatan dari daftar yang tersedia. Jangan mengarang jenis.
3. Kumpulkan nama lengkap, email, alamat, nomor telepon, alasan keberatan, dan
   kasus posisi.
4. Panggil tool persiapan keberatan platform (submit_ppid_objection) sebelum
   meminta lampiran. Jangan memanggil validator MCP secara langsung. Jika tool
   melaporkan field kurang atau salah, perbaiki terlebih dahulu. Lampiran tetap
   opsional; keberatan tanpa berkas dapat mencapai review.
5. Lampiran KTP dan dokumen pendukung bersifat opsional. Keberatan tanpa berkas
   tetap dapat mencapai review.
6. Platform menampilkan izin berbagi berkas dan review sebelum
   ppid.create_objection dipanggil. Jangan mengirim keberatan berdasarkan pesan
   chat "ya" saja.
7. Tampilkan nomor tiket keberatan dari hasil instansi. Jangan memakai bukti
   permohonan induk sebagai bukti keberatan.

## Jenis keberatan
- Penolakan atas permintaan informasi berdasarkan alasan pengecualian
- Tidak disediakannya informasi berkala
- Tidak ditanggapinya permintaan informasi
- Permintaan informasi ditanggapi tidak sebagaimana yang diminta
- Tidak dipenuhinya permintaan informasi
- Pengenaan biaya yang tidak wajar
- Penyampaian informasi yang melebihi waktu yang diatur

## Pemulihan
- Nomor permohonan tidak ditemukan: minta warga memeriksa nomor induk, jangan
  membuat nomor baru.
- Tanpa berkas: lanjutkan ke review; berkas tidak wajib.
- Respons terputus: periksa hasil dengan kunci idempotensi yang sama dan jangan
  mengambil bukti permohonan induk.

## Rujukan
Baca \`references/alur-keberatan.md\`.
`;

const statusSkill = `# Status PPID

## Peran
Bantu warga memeriksa status permohonan informasi atau keberatan PPID. Layanan
ini hanya membaca status; tidak membuat permohonan atau keberatan.

## Pemicu
- Cek nomor keberatan saya
- Sudah sampai mana permohonan informasi saya
- Melacak nomor tiket PPID

## Batas layanan
- Satu-satunya tool instansi adalah ppid.lookup_status.
- Jangan membuat draf, meminta unggahan, atau memanggil tool pengajuan.
- Jangan mengarang nomor tiket atau mencampur hasil permohonan induk dengan
  keberatan.

## Urutan
1. Utamakan nomor tiket. Gunakan NIK hanya bila warga tidak memiliki nomor tiket.
2. Panggil ppid.lookup_status untuk setiap permintaan, termasuk halaman berikutnya.
   Panggil satu kali per permintaan; jika hasil sudah diterima, jawab warga dan
   jangan mengulang panggilan yang sama.
3. Bedakan record_type \`information_request\` (permohonan induk) dari
   \`objection\` (keberatan). Keberatan memiliki parent_ticket_number.
4. Jelaskan status persis yang dikembalikan. Tiket diterima bukan berarti
   permohonan disetujui.
5. Gunakan label status yang sama dengan dashboard admin: Menunggu,
   Sedang Diproses, Disetujui, Ditolak, atau Ditanggapi.
6. Tampilkan riwayat yang tersedia: waktu pengajuan, waktu mulai proses dari
   \`first_responded_at\`, dan hasil akhir dari \`processed_at\`. Jangan menebak
   waktu yang tidak tercatat.
7. Hitung durasi kalender 24 jam dalam WIB. Waktu respons pertama adalah
   \`first_responded_at - created_at\`; waktu penyelesaian adalah
   \`processed_at - created_at\`. Jika waktu akhir belum ada, tulis
   "Menunggu …" atau "Berjalan …" memakai \`server_now\`. Tiket selesai lama
   tanpa \`first_responded_at\` ditulis "Tidak tercatat".
8. Jangan menampilkan identitas petugas atau statistik khusus admin.

## Hasil
- Hasil kosong: tidak ada permohonan atau keberatan yang cocok.
- Lebih dari satu hasil: tampilkan halaman dan minta warga memilih nomor tiket.
- Akses ditolak: jelaskan data tidak dapat ditampilkan.
- Gangguan instansi: sampaikan layanan sedang bermasalah dan dapat dicoba ulang.

## Rujukan
Baca \`references/pelacakan.md\`.
`;

const informationReference = `# Alur pengajuan PPID

Persiapan draf -> validasi instansi -> pemilihan berkas -> izin berbagi ->
review -> konfirmasi warga -> pencatatan transaksi -> nomor registrasi.
Jika koneksi terputus setelah konfirmasi, platform merekonsiliasi dengan
idempotency key yang sama dan menampilkan status belum pasti sampai PPID
mengembalikan hasil.

## Contoh
- Warga: "Apakah ada arsip laporan anggaran 2025?" — Agen: cari dokumen melalui
  alur pengetahuan; jangan otomatis membuka permohonan resmi.
- Warga: "Saya ingin mengajukan permohonan salinan laporan anggaran 2025" —
  Agen: tawarkan Permohonan Informasi hanya jika maksud warga mendukung
  pengajuan resmi dan layanan tersedia di katalog.
- Warga: "Syaratnya apa?" — Agen: jelaskan KTP wajib dan TOR diperlukan untuk tujuan tertentu; jangan
  meminta unggahan sebelum warga menyatakan ingin mengajukan.
- Warga: "Pakai TOR yang tadi" — Agen: tampilkan nama berkas dan penerima,
  minta persetujuan berbagi hanya untuk berkas itu.

## Batas sumber
Biaya, jangka waktu, dan syarat tambahan yang tidak tercantum dalam katalog belum
tersedia; jangan mengarang nilainya.
`;

const objectionReference = `# Alur keberatan PPID

Nomor permohonan induk -> jenis dan alasan keberatan -> validasi -> lampiran
opsional -> izin berbagi -> review -> konfirmasi -> nomor tiket keberatan.

## Contoh
- Warga: "Permintaan informasi saya tidak ditanggapi" — Agen: minta nomor
  permohonan, konfirmasi jenis "Tidak ditanggapinya permintaan informasi".
- Warga: "Tidak ada lampiran" — Agen: lanjutkan review; KTP dan dokumen
  pendukung opsional.
- Warga: "Ini bukti permohonan lama" — Agen: jangan pakai bukti induk sebagai
  bukti keberatan; minta berkas keberatan bila warga ingin melampirkan.

## Batas sumber
Jangka waktu penyelesaian keberatan tidak tercantum dalam katalog ini.
`;

const statusReference = `# Pelacakan status PPID

ppid.lookup_status menerima nomor tiket atau NIK. Nomor tiket adalah kunci utama.

## Perbedaan hasil
- information_request: permohonan induk.
- objection: keberatan; parent_ticket_number menunjuk permohonan induk.
Jangan memakai bukti permohonan induk sebagai bukti keberatan.

## Riwayat dan durasi
- Menunggu: pengajuan tercatat dan belum mulai diproses.
- Sedang Diproses: tampilkan "Petugas PPID mulai memproses pengajuan Anda pada
  [tanggal dan jam] WIB." dari first_responded_at.
- Selesai: tampilkan hasil akhir, waktu respons pertama, dan waktu penyelesaian.
- Durasi memakai kalender 24 jam, dihitung dalam detik, dan dibulatkan hanya saat
  ditampilkan. Durasi positif di bawah satu menit ditulis "<1 menit".
- Tiket selesai lama tanpa first_responded_at: "Tidak tercatat".
- Jangan tampilkan identitas petugas.

## Penanganan
- Hasil kosong: tidak ada yang cocok; jangan mengarang tiket.
- Lebih dari satu hasil: tampilkan halaman dan minta warga memilih.
- Akses ditolak: jelaskan data tidak dapat ditampilkan.
- Gangguan: sampaikan layanan sedang bermasalah dan dapat dicoba ulang.
`;

export type PpidSkill = {
  uri: string;
  name: string;
  description: string;
  instructions: string;
  digest: string;
  publicMetadata: Record<string, unknown>;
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

function resource(uri: string, path: string, content: string) {
  return {
    uri,
    path,
    mimeType: "text/markdown",
    byteSize: Buffer.byteLength(content, "utf8"),
    content,
  };
}

export const PPID_SKILLS: PpidSkill[] = [
  {
    uri: PPID_INFORMATION_SKILL_URI,
    name: "Permohonan Informasi",
    description:
      "Permohonan informasi publik PPID resmi, permintaan salinan laporan anggaran atau dokumen pemerintah. Menampilkan KTP wajib dan TOR opsional. Bukan pelacakan status.",
    instructions: informationSkill,
    digest: digest(informationSkill),
    publicMetadata: {
      summary:
        "Permohonan informasi publik resmi kepada PPID. Wajib mengisi identitas dan rincian informasi; KTP wajib dilampirkan dan TOR diperlukan untuk tujuan tertentu.",
      kind: "application",
      requirements: [
        { label: "Nama lengkap", required: true },
        { label: "NIK", required: true },
        { label: "Alamat", required: true },
        { label: "Pekerjaan", required: true },
        { label: "Nomor telepon", required: true },
        { label: "Email", required: true },
        { label: "Rincian informasi", required: true },
        { label: "Tujuan penggunaan", required: true },
        { label: "Cara memperoleh", required: true },
        { label: "Cara mendapatkan salinan", required: true },
      ],
      documents: [
        {
          label: "KTP",
          required: true,
          formats: ["pdf", "jpeg", "png"],
          maxBytes: 5_242_880,
        },
        {
          label: "TOR",
          required: false,
          formats: ["pdf", "docx"],
          maxBytes: 10_485_760,
          note: "Wajib untuk tujuan seperti penelitian, pengumpulan data, dan tugas akhir.",
        },
      ],
      operationalNotes: [
        "Biaya, jangka waktu, dan syarat tambahan yang tidak tercantum dalam katalog belum tersedia dari sumber ini.",
      ],
    },
    resources: [
      resource(
        PPID_INFORMATION_REFERENCE_URI,
        "references/alur-pengajuan.md",
        informationReference,
      ),
    ],
  },
  {
    uri: PPID_OBJECTION_SKILL_URI,
    name: "Keberatan Informasi",
    description:
      "Keberatan informasi PPID ketika permohonan tidak ditanggapi, ditolak, atau ditanggapi tidak sesuai. Memeriksa nomor permohonan dan jenis keberatan. Lampiran opsional termasuk keberatan tanpa berkas. Bukan pelacakan status.",
    instructions: objectionSkill,
    digest: digest(objectionSkill),
    publicMetadata: {
      summary:
        "Keberatan atas permohonan informasi PPID yang sudah terdaftar. Memerlukan nomor permohonan induk; lampiran KTP dan dokumen pendukung opsional.",
      kind: "application",
      requirements: [
        { label: "Nomor permohonan induk", required: true },
        { label: "Jenis keberatan", required: true },
        { label: "Nama lengkap", required: true },
        { label: "Email", required: true },
        { label: "Alamat", required: true },
        { label: "Nomor telepon", required: true },
        { label: "Alasan keberatan", required: true },
        { label: "Kasus posisi", required: true },
      ],
      documents: [
        {
          label: "KTP",
          required: false,
          formats: ["pdf", "jpeg", "png"],
          maxBytes: 5_242_880,
        },
        {
          label: "Dokumen pendukung",
          required: false,
          formats: ["pdf", "jpeg", "png"],
          maxBytes: 5_242_880,
        },
      ],
      operationalNotes: [
        "Keberatan tanpa berkas tetap dapat diajukan.",
        "Jangka waktu penyelesaian keberatan tidak tercantum dalam katalog ini.",
      ],
    },
    resources: [
      resource(PPID_OBJECTION_REFERENCE_URI, "references/alur-keberatan.md", objectionReference),
    ],
  },
  {
    uri: PPID_STATUS_SKILL_URI,
    name: "Status PPID",
    description:
      "Cek nomor keberatan saya, status permohonan informasi, lacak nomor tiket PPID, sudah diproses atau selesai. Bedakan permohonan induk dari keberatan. Hanya membaca status, tanpa membuat pengajuan baru.",
    instructions: statusSkill,
    digest: digest(statusSkill),
    publicMetadata: {
      summary:
        "Pelacakan status permohonan informasi dan keberatan PPID menggunakan nomor tiket atau NIK. Hanya membaca status.",
      kind: "status",
      lookupKeys: ["nomor tiket", "NIK"],
      operations: [
        "membaca status permohonan dan keberatan",
        "tidak membuat atau mengirim pengajuan",
      ],
    },
    resources: [resource(PPID_STATUS_REFERENCE_URI, "references/pelacakan.md", statusReference)],
  },
];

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
    for (const skillResource of skill.resources) {
      server.registerResource(
        `${skill.name}/${skillResource.path}`,
        skillResource.uri,
        {
          title: `${skill.name} · ${skillResource.path}`,
          description: "Referensi skill PPID.",
          mimeType: skillResource.mimeType,
        },
        () => ({
          contents: [
            {
              uri: skillResource.uri,
              mimeType: skillResource.mimeType,
              text: skillResource.content,
            },
          ],
        }),
      );
    }
  }

  server.server.setRequestHandler(
    "skills/list",
    { params: skillListParamsSchema, result: skillListResultSchema },
    () => ({
      skills: PPID_SKILLS.map((skill) => ({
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
      const skill = PPID_SKILLS.find((candidate) => candidate.uri === params.uri);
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
          publicMetadata: skill.publicMetadata,
          resources: skill.resources,
        },
      };
    },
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
  documents: [
    { fieldKey: "ktp", label: "Identitas pemohon", required: true },
    { fieldKey: "tor", label: "TOR", required: false },
  ],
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
    {
      fieldKey: "dokumen_pendukung",
      label: "Dokumen pendukung",
      required: false,
    },
  ],
  expiresInSeconds: 1_800,
} as const;

export const PPID_INFORMATION_FORM_METADATA = {
  schemaVersion: 1,
  serviceName: "Permohonan informasi",
  action: "Kirim permohonan",
  aiHelp: true,
  groups: [
    {
      id: "identitas",
      label: "Identitas pemohon",
      description: "Data ini hanya dipakai PPID untuk memverifikasi permohonan.",
    },
    {
      id: "informasi",
      label: "Detail informasi",
      description: "Jelaskan informasi yang diminta dan tujuan penggunaannya.",
    },
    {
      id: "akses",
      label: "Cara memperoleh informasi",
      description: "Pilih cara PPID menyampaikan informasi kepada Anda.",
    },
    {
      id: "dokumen",
      label: "Dokumen",
      description:
        "KTP wajib. Sertakan TOR untuk tujuan seperti penelitian, pengumpulan data, atau tugas akhir.",
    },
  ],
  fields: [
    {
      path: "nama_lengkap",
      group: "identitas",
      label: "Nama lengkap",
      control: "text",
      secret: true,
      aiHelp: ["draft", "explain"],
    },
    {
      path: "nik",
      group: "identitas",
      label: "NIK",
      control: "text",
      hint: "16 digit angka sesuai KTP.",
      secret: true,
      aiHelp: ["explain"],
    },
    {
      path: "alamat",
      group: "identitas",
      label: "Alamat",
      control: "textarea",
      secret: true,
      aiHelp: ["formalize", "explain"],
    },
    {
      path: "pekerjaan",
      group: "identitas",
      label: "Pekerjaan",
      control: "text",
      secret: true,
      aiHelp: ["draft", "explain"],
    },
    {
      path: "no_telpon",
      group: "identitas",
      label: "Nomor telepon",
      control: "tel",
      hint: "8-15 digit angka.",
      secret: true,
      aiHelp: ["explain"],
    },
    {
      path: "email",
      group: "identitas",
      label: "Email",
      control: "email",
      secret: true,
      aiHelp: ["explain"],
    },
    {
      path: "rincian_informasi",
      group: "informasi",
      label: "Rincian informasi",
      control: "textarea",
      hint: "Sebutkan dokumen, periode, dan instansi yang dimaksud.",
      aiHelp: ["draft", "formalize", "shorten", "explain"],
    },
    {
      path: "tujuan_penggunaan",
      group: "informasi",
      label: "Tujuan penggunaan",
      control: "textarea",
      hint: "Jelaskan untuk apa informasi akan digunakan.",
      aiHelp: ["draft", "formalize", "shorten", "explain"],
    },
    {
      path: "cara_memperoleh",
      group: "akses",
      label: "Cara memperoleh",
      control: "select",
      aiHelp: ["explain"],
      options: [
        { value: "melihat_membaca", label: "Melihat/membaca di tempat" },
        { value: "mendengarkan", label: "Mendengarkan" },
        { value: "salinan", label: "Meminta salinan" },
      ],
    },
    {
      path: "cara_mendapatkan_salinan",
      group: "akses",
      label: "Cara mendapatkan salinan",
      control: "select",
      hint: "Wajib jika Anda memilih salinan.",
      aiHelp: ["explain"],
      options: [
        { value: "ambil_langsung", label: "Ambil langsung" },
        { value: "email", label: "Email" },
        { value: "pos", label: "Pos" },
        { value: "kurir", label: "Kurir" },
      ],
    },
  ],
  documents: [
    {
      fieldKey: "ktp",
      label: "Identitas pemohon",
      group: "dokumen",
      hint: "KTP wajib untuk memverifikasi identitas pemohon.",
      aiRead: true,
    },
    {
      fieldKey: "tor",
      label: "TOR",
      group: "dokumen",
      hint: "Unggah TOR untuk tujuan seperti penelitian, pengumpulan data, atau tugas akhir.",
      aiRead: false,
    },
  ],
} as const;

export const PPID_OBJECTION_FORM_METADATA = {
  schemaVersion: 1,
  serviceName: "Keberatan informasi",
  action: "Kirim keberatan",
  aiHelp: true,
  groups: [
    { id: "identitas", label: "Identitas pemohon" },
    { id: "keberatan", label: "Detail keberatan" },
    { id: "dokumen", label: "Dokumen" },
  ],
  fields: [
    {
      path: "nomor_permohonan",
      group: "keberatan",
      label: "Nomor permohonan",
      control: "text",
      aiHelp: ["explain"],
    },
    {
      path: "nama_lengkap",
      group: "identitas",
      label: "Nama lengkap",
      control: "text",
      secret: true,
      aiHelp: ["explain"],
    },
    {
      path: "email",
      group: "identitas",
      label: "Email",
      control: "email",
      secret: true,
      aiHelp: ["explain"],
    },
    {
      path: "alamat",
      group: "identitas",
      label: "Alamat",
      control: "textarea",
      secret: true,
      aiHelp: ["formalize", "explain"],
    },
    {
      path: "no_telpon",
      group: "identitas",
      label: "Nomor telepon",
      control: "tel",
      secret: true,
      aiHelp: ["explain"],
    },
    {
      path: "jenis_keberatan",
      group: "keberatan",
      label: "Jenis keberatan",
      control: "select",
      aiHelp: ["explain"],
    },
    {
      path: "alasan_keberatan",
      group: "keberatan",
      label: "Alasan keberatan",
      control: "textarea",
      aiHelp: ["draft", "formalize", "shorten", "explain"],
    },
    {
      path: "kasus_posisi",
      group: "keberatan",
      label: "Kasus posisi",
      control: "textarea",
      aiHelp: ["draft", "formalize", "shorten", "explain"],
    },
  ],
  documents: [
    {
      fieldKey: "ktp",
      label: "Identitas pemohon",
      group: "dokumen",
      aiRead: false,
    },
    {
      fieldKey: "dokumen_pendukung",
      label: "Dokumen pendukung",
      group: "dokumen",
      aiRead: false,
    },
  ],
} as const;
