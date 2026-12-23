const catalog: Readonly<Record<string, string>> = {
  "ui.akses-ditolak.e7bf45ff": "Akses ditolak.",
  "ui.alasan-penolakan.a46ff933": "Alasan penolakan:",
  "ui.berikutnya.1b4ac3d4": "Berikutnya",
  "ui.coba-lagi.3a4d28a1": "Coba lagi",
  "ui.diajukan.2c509d53": "Diajukan",
  "ui.halaman.33006587": "Halaman ",
  "ui.jenis-keberatan.03918eb5": "Jenis keberatan",
  "ui.jenis.fabb2b5c": "Jenis",
  "ui.layanan-instansi-tidak-tersedia.6857067f": "Layanan instansi tidak tersedia.",
  "ui.mulai-diproses.7333e644": "Mulai diproses",
  "ui.nomor-tiket-atau-nik.f5e84600": "Nomor tiket atau NIK",
  "ui.respons-resmi.97f68813": "Respons resmi:",
  "ui.sebelumnya.c9caf74c": "Sebelumnya",
  "ui.sedang-diproses.b8c5d75f": "Sedang Diproses.",
  "ui.selesai.94388531": "Selesai",
  "ui.tidak-ada-hasil.9727002b": "Tidak ada hasil.",
  "ui.tiket-induk.949835e7": "Tiket induk",
  "ui.waktu-penyelesaian.13060188": "Waktu penyelesaian",
  "ui.waktu-respons-pertama.82ae6591": "Waktu respons pertama",
};

export function t(key: string): string {
  return catalog[key] ?? key;
}
