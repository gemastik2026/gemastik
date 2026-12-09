export type PpidSkillStatus = "published" | "draft" | "archived";

export type PpidSkillDemoItem = {
  id: string;
  name: string;
  description: string;
  status: PpidSkillStatus;
  updatedAt: string;
  instructions: string;
  tools: Array<{ name: string; mode: "Baca" | "Tulis" }>;
  fields: string[];
  steps: Array<{ title: string; description: string; tool?: string }>;
  samplePrompt: string;
  sampleResponse: string;
  packageFiles?: Array<{ path: string; text: string }>;
};

export const PPID_SKILL_DEMO_ITEMS: PpidSkillDemoItem[] = [
  {
    id: "ppid-information-request",
    name: "Permohonan Informasi Publik",
    description: "Memandu pemohon hingga permohonan informasi berhasil diregistrasi.",
    status: "published",
    updatedAt: "29 Jul 2026",
    instructions:
      "Bantu warga mengajukan permohonan secara bertahap. Validasi kelengkapan data dan minta konfirmasi sebelum permohonan dikirim.",
    tools: [
      { name: "ppid.validate_information_request", mode: "Baca" },
      { name: "ppid.create_information_request", mode: "Tulis" },
    ],
    fields: [
      "Nama lengkap",
      "NIK",
      "Alamat",
      "Nomor WhatsApp",
      "Rincian informasi",
      "Tujuan penggunaan",
      "Lampiran KTP",
    ],
    steps: [
      {
        title: "Pahami kebutuhan",
        description: "Tanyakan informasi yang dicari dan tujuan penggunaannya.",
      },
      { title: "Lengkapi identitas", description: "Kumpulkan identitas serta kontak pemohon." },
      {
        title: "Validasi data",
        description: "Periksa kelengkapan data permohonan.",
        tool: "ppid.validate_information_request",
      },
      { title: "Minta konfirmasi", description: "Tampilkan ringkasan sebelum permohonan dikirim." },
      {
        title: "Registrasikan",
        description: "Kirim permohonan dan tampilkan nomor tiket.",
        tool: "ppid.create_information_request",
      },
    ],
    samplePrompt: "Saya ingin meminta data realisasi APBD tahun 2025.",
    sampleResponse:
      "Tentu, saya bantu mengajukan permohonan tersebut. Sebelum dilanjutkan, siapa nama lengkap Anda?",
  },
  {
    id: "ppid-request-status",
    name: "Pelacakan Status Permohonan",
    description: "Memeriksa status dan tahapan permohonan berdasarkan nomor registrasi.",
    status: "published",
    updatedAt: "28 Jul 2026",
    instructions:
      "Minta nomor registrasi, cari status terbaru, lalu jelaskan tahapan dan tindak lanjut tanpa mengarang informasi.",
    tools: [
      { name: "ppid.lookup_status", mode: "Baca" },
      { name: "ppid.reconcile_information_request", mode: "Tulis" },
    ],
    fields: ["Nomor registrasi", "Nomor WhatsApp"],
    steps: [
      { title: "Minta nomor registrasi", description: "Pastikan format nomor tiket sesuai." },
      {
        title: "Cari permohonan",
        description: "Ambil status terbaru dari PPID.",
        tool: "ppid.lookup_status",
      },
      { title: "Jelaskan progres", description: "Sampaikan tahapan aktif dan tindak lanjut." },
    ],
    samplePrompt: "Cek permohonan PPID-2026-00128.",
    sampleResponse:
      "Permohonan PPID-2026-00128 sedang diverifikasi oleh PPID Pelaksana. Tidak ada dokumen tambahan yang perlu dilengkapi.",
  },
  {
    id: "ppid-objection",
    name: "Pengajuan Keberatan",
    description: "Membantu warga menyiapkan pengajuan keberatan kepada Atasan PPID.",
    status: "published",
    updatedAt: "28 Jul 2026",
    instructions:
      "Verifikasi permohonan awal, bantu menentukan dasar keberatan, lalu minta konfirmasi sebelum pengajuan diteruskan.",
    tools: [
      { name: "ppid.lookup_status", mode: "Baca" },
      { name: "ppid.create_objection", mode: "Tulis" },
    ],
    fields: ["Nomor permohonan", "Alasan keberatan", "Uraian keberatan", "Kontak pemohon"],
    steps: [
      {
        title: "Verifikasi permohonan",
        description: "Pastikan permohonan awal ditemukan.",
        tool: "ppid.lookup_status",
      },
      { title: "Pilih alasan", description: "Tentukan dasar keberatan yang sesuai." },
      { title: "Susun uraian", description: "Rangkum keberatan secara jelas." },
      {
        title: "Konfirmasi dan kirim",
        description: "Registrasikan setelah disetujui.",
        tool: "ppid.create_objection",
      },
    ],
    samplePrompt: "Saya ingin mengajukan keberatan atas permohonan yang ditolak.",
    sampleResponse:
      "Saya dapat membantu. Mohon berikan nomor registrasi permohonan awal agar riwayatnya dapat diperiksa.",
  },
  {
    id: "ppid-public-information-search",
    name: "Pencarian Informasi Publik",
    description: "Mencari dokumen publik sebelum warga membuat permohonan baru.",
    status: "draft",
    updatedAt: "27 Jul 2026",
    instructions:
      "Cari berdasarkan topik, perangkat daerah, dan tahun. Tawarkan permohonan baru hanya jika informasi belum tersedia.",
    tools: [{ name: "ppid.search_public_information", mode: "Baca" }],
    fields: ["Topik informasi", "Perangkat daerah", "Rentang tahun"],
    steps: [
      { title: "Pahami topik", description: "Perjelas informasi dan periode yang dicari." },
      {
        title: "Cari katalog",
        description: "Telusuri daftar informasi publik.",
        tool: "ppid.search_public_information",
      },
      { title: "Tampilkan hasil", description: "Berikan sumber dan tautan dokumen." },
    ],
    samplePrompt: "Ada data proyek jalan tahun 2025?",
    sampleResponse:
      "Saya menemukan dokumen Daftar Paket Pekerjaan Jalan Kabupaten 2025. Apakah Anda ingin membuka dokumennya?",
  },
  {
    id: "ppid-service-statistics",
    name: "Statistik Layanan PPID",
    description: "Menyajikan ringkasan permohonan dan penyelesaian layanan PPID.",
    status: "archived",
    updatedAt: "18 Jul 2026",
    instructions:
      "Tampilkan statistik agregat tanpa data pribadi. Selalu sebutkan periode dan waktu pembaruan data.",
    tools: [{ name: "ppid.get_service_statistics", mode: "Baca" }],
    fields: ["Periode laporan", "Jenis layanan"],
    steps: [
      { title: "Tentukan periode", description: "Tanyakan rentang waktu laporan." },
      {
        title: "Ambil statistik",
        description: "Muat data agregat PPID.",
        tool: "ppid.get_service_statistics",
      },
      { title: "Susun ringkasan", description: "Jelaskan metrik utama." },
    ],
    samplePrompt: "Berapa permohonan yang masuk bulan ini?",
    sampleResponse:
      "Pada Juli 2026 terdapat 86 permohonan. Sebanyak 62 sudah selesai dan 19 masih diproses.",
  },
];

export function createBlankPpidSkill(): PpidSkillDemoItem {
  return {
    id: `ppid-skill-${String(Date.now())}`,
    name: "",
    description: "",
    status: "draft",
    updatedAt: "Baru saja",
    instructions: "",
    tools: [{ name: "ppid.search_public_information", mode: "Baca" }],
    fields: ["Nama lengkap", "Nomor WhatsApp"],
    steps: [
      { title: "Pahami kebutuhan", description: "Tanyakan kebutuhan warga." },
      { title: "Berikan layanan", description: "Jalankan alur layanan yang sesuai." },
    ],
    samplePrompt: "Saya membutuhkan bantuan layanan PPID.",
    sampleResponse: "Tentu, saya siap membantu. Informasi apa yang Anda butuhkan?",
  };
}
