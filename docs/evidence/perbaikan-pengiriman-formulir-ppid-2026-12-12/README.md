# Bukti perbaikan formulir Gov-Agent dan pengiriman PPID

Tanggal: 12 Desember 2026

## Cakupan perubahan

- `aiWritable` pada `gov.gemastik/form.fields[]` dengan default `true`, termasuk metadata dan draf lama tanpa atribut.
- Validasi per kolom pada `validateFormChange` dipakai jalur manual dan AI. Nilai boolean diterima untuk kontrol checkbox.
- `patchAi` memakai definisi layanan aktif, menegakkan izin tulis, dan mengembalikan `savedFields` serta `rejected` per kolom tanpa mengulang nilai sensitif.
- `get_form_state` memuat opsi, petunjuk, batas panjang, dan izin tulis efektif; nilai sensitif disaring termasuk pada payload bertingkat.
- `edit_form_fields` menjadi satu jalur perubahan dengan batas 200 kolom dan hasil per kolom.
- Konteks server memuat tiket resmi terakhir dari operasi `submitted` tanpa migrasi database.
- Pesan konfirmasi asisten dibuat dengan satu panggilan model tanpa tool berbatas 5 detik dan kalimat cadangan yang memuat tiket persis.
- MCP App PPID memakai validasi kolom aksesibel, `save_form_draft`, `read_form_draft`, `refresh_form`, dan `flush_form_fields`. Draf disimpan berurutan agar beberapa kolom tidak saling menimpa revisi.
- Host memuat resource MCP App melalui `resources/read` dan menaruhnya di iframe `srcdoc` dengan sandbox opaque-origin. Tidak ada cookie atau origin host di dalam aplikasi formulir.
- Adaptor MCP Gov-Agent menyajikan resource `text/html;profile=mcp-app` serta tool draf dengan `_meta.ui.visibility: ["app"]`.
- Modal **Pengiriman berhasil** menyalin nomor tiket tanpa menutup dialog, menampilkan umpan balik, dan **OK** membuka draf aktif berikutnya.
- Draf lokal, lampiran, fokus, dan pesan validasi dibersihkan setelah konfirmasi resmi; hasil `unknown` tetap membekukan draf dan `invalid` mempertahankan isian.
- Untuk “cek status nomor tiketnya”, instruksi server memaksa `search_services` lalu `offer_service` pada giliran yang sama, sehingga kartu **Status PPID** muncul. Menerima kartu hanya mengaktifkan layanan; permintaan berikutnya memakai tiket yang tersimpan.

## Verifikasi otomatis

```text
platform-api typecheck  : lulus
platform-api lint       : lulus
platform-api tests      : 104 passed, 18 skipped (termasuk integrasi AI opsional)
platform-web typecheck  : lulus
platform-web lint       : lulus
platform-web tests      : 821 passed, 2 skipped
ppid typecheck          : lulus
ppid lint               : lulus
ppid tests              : 138 passed, 3 skipped
```

## Verifikasi end-to-end yang dijalankan

| Berkas | Hasil | Cakupan |
| --- | --- | --- |
| `api-acceptance.txt` | **11/11** | Kontrak, kepemilikan draf, simpan parsial, konflik, dokumen, validasi, klik Kirim bersamaan, transaksi PPID tunggal, resource MCP App, sakelar layanan. |
| `browser-acceptance.txt` | **11/11** | Desktop 1440 dan ponsel 390, focus errors, pesan per kolom, modal tiket, clipboard berhasil/gagal, pesan chat, reload satu konfirmasi, draf baru kosong, sandbox opaque-origin. |
| `status-acceptance.txt` | **5/5** | Kartu Status PPID muncul, menerima kartu tidak menjalankan lookup, cek berikutnya memakai tiket percakapan, tiket yang disebut eksplisit dipakai, menolak kartu tetap di layanan lama. |
| `reconciliation-acceptance.txt` | **4/4** | Draf `unknown` direkonsiliasi ke tiket resmi, pesan memakai ID operasi, pengulangan tidak menambah pesan, tidak ada transaksi kedua. |
| `adapter-http-acceptance.txt` | **7/7** | Penemuan tool app-only dan resource `ui://`, MIME `text/html;profile=mcp-app`, `read_form_draft`, `save_form_draft`, baca ulang revisi, penolakan tool lintas koneksi. |
| `ai-edit-acceptance.txt` | **4/4** | `patchAi` (jalur server `edit_form_fields`) pada kontrak PPID nyata: kolom sah, opsi invalid, kolom `secret`; kontrak berbeda >5 kolom dengan teks/select/angka/tanggal/checkbox, `aiWritable:false`, `readOnly`, nilai invalid; edit manual `aiWritable:false`; default draf lama; perubahan metadata saat draf aktif; sakelar AI mati. |

Uji integrasi AI dijalankan dengan database pengujian:

```powershell
$env:DATABASE_URL_TEST="postgres://.../govagent"
npm test --workspace @gemastik/platform-api -- --run test/integration/form-ai-edit.test.ts --reporter=verbose
```


Tangkapan layar: `desktop-validation.png`, `desktop-receipt.png`,
`desktop-after-reload.png`, `mobile-form.png`, `status-ppid.png`.

## Catatan

Uji memakai data sintetis dan tiket PPID nyata. Clipboard berhasil diuji
melalui izin browser, dan kegagalan clipboard diuji dengan menolak
`navigator.clipboard.writeText`.
