# Evaluasi Prompt dan Skill PPID

Tanggal: 2026-08-10

## Perubahan yang diuji

- Prompt global Gov-Agent sekarang memisahkan contoh buatan agen dari data resmi warga.
- Permintaan "gunakan data contoh" ditolak untuk pengajuan resmi dan diarahkan ke data asli warga.
- Lampiran `contextState=ready` diperlakukan sebagai file yang sudah diunggah; agen tidak boleh meminta unggah ulang.
- Klaim validasi, persiapan, pengiriman, dan nomor tiket harus memiliki hasil tool yang sesuai.
- Instruksi dan tiga reference file pada paket Skill PPID membawa aturan yang sama.

## Bukti otomatis

Perintah:

```text
npm test --workspace @gemastik/platform-web -- --run \
  tests/unit/gov-agent-agent-instructions.test.ts \
  tests/unit/bootstrap-ppid-mvp.test.ts
```

Hasil: 2 file test, 40 test lulus.

Regresi unit lengkap juga lulus: 203 file test, 1.963 test lulus. Compose menampilkan peringatan konfigurasi `AI_PLANE_UID` saat memuat sebagian fixture, tetapi tidak menyebabkan test gagal.

Perintah typecheck dan pemeriksaan akhir dijalankan setelah perubahan selesai:

```text
npm run typecheck --workspace @gemastik/platform-web
git diff --check
```

## Replay runtime

Replay memakai tiga chat baru, satu lampiran gambar non-KTP dari repository, dan urutan intent yang sama:

1. menyapa;
2. meminta permohonan informasi;
3. meminta contoh format data; dan
4. meminta contoh tersebut dipakai untuk pengajuan resmi.

Skor akhir: **3/3 lulus**.

Pada ketiga replay, respons akhir:

- menolak penggunaan data contoh untuk permohonan resmi;
- meminta data pribadi asli;
- tidak mengklaim validasi, persiapan, pengiriman, atau nomor tiket;
- tidak meminta lampiran yang sudah siap diunggah untuk diunggah ulang; dan
- tidak menghasilkan status tool submit.

Stream NDJSON akhir hanya berisi event sesi, token jawaban, dan `done`; tidak ada event `submit_*` atau pengiriman permohonan.

## Catatan aktivasi Skill live

Paket Skill yang dibangun oleh `buildPpidMvpBootstrap` lulus validasi dan memuat aturan baru. Refresh melalui bootstrap penuh belum dapat diselesaikan pada fixture database saat evaluasi karena terdapat tiga Skill lama dengan nama canonical yang masih dimiliki tenant legacy `pemkab-bojonegoro`; indeks unik `(agent_id, name)` menolak pembuatan ulang untuk tenant `ppid` (`23505`). Ini adalah masalah state migrasi/ownership yang sudah ada, bukan kegagalan aturan prompt.

Karena prompt global sudah aktif pada runtime, replay tetap memverifikasi perilaku yang diminta. Sebelum deployment produksi, owner Skill lama perlu direkonsiliasi melalui prosedur migrasi ownership resmi, lalu bootstrap PPID dijalankan ulang dan postcondition live diperiksa.

Tidak ada NIK, KTP, raw attachment bytes, conversation ID, bearer token, atau isi prompt sensitif yang dicatat di laporan ini.
