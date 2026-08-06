# Chat Attachment Processing Spinner Design

**Tanggal:** 2026-08-07  
**Status:** Disetujui

## Tujuan

Membuat status pemrosesan attachment pada composer Gov-Agent akurat secara
visual dan mudah dipahami. Spinner harus tetap berputar sampai file yang
didukung MinerU selesai diparse dan context-nya siap digunakan LLM. Tombol
kirim harus terlihat jelas nonaktif selama upload atau parsing berlangsung.

## Ruang Lingkup

Termasuk:

- mengganti teks `Memproses…` pada kartu attachment dengan spinner;
- mempertahankan spinner selama upload, finalisasi transport, dan parsing
  context;
- menghentikan spinner hanya pada state terminal: siap, gagal, atau tidak
  tersedia;
- menampilkan aksi **Coba lagi** jika parsing file yang didukung MinerU gagal;
- tidak memulai polling parsing untuk file yang tidak didukung MinerU;
- memperjelas warna tombol kirim disabled pada hero dan dialog composer; dan
- menambah coverage test untuk state UI tersebut.

Tidak termasuk:

- perubahan API attachment, worker parsing, atau kontrak status server;
- perubahan kebijakan file yang didukung MinerU;
- perubahan aturan pengiriman untuk file unsupported atau file yang parsing-nya
  gagal;
- perubahan layout composer di luar status attachment dan tombol kirim.

## Desain UI

`AttachmentCard` memakai state yang sudah ada:

```ts
const isUploadProcessing = ["pending", "uploading", "finalizing"]
  .includes(attachment.uploadStatus);
const isContextProcessing =
  attachment.uploadStatus === "ready" &&
  attachment.contextStatus === "pending";
const isProcessing = isUploadProcessing || isContextProcessing;
const canRetry =
  attachment.uploadStatus === "failed" ||
  (attachment.uploadStatus === "ready" &&
    attachment.contextStatus === "failed");
```

Saat `isProcessing`, area status hanya menampilkan ikon spinner berputar.
Ikon memiliki label aksesibilitas `Memproses berkas`, tetapi tidak menampilkan
teks status “Memproses…” di kartu.

Saat parsing berhasil, kartu menampilkan `Siap`. Saat parsing gagal, spinner
berhenti, status menjadi `Gagal`, dan tombol `Coba lagi` ditampilkan. Saat
context `unavailable`, kartu tidak menampilkan spinner parsing dan tetap
mengikuti status transport yang sudah ada.

Tombol kirim yang `disabled` menggunakan latar abu-abu, ikon abu-abu gelap,
tanpa bayangan, dan kursor `not-allowed`. Gaya ini diterapkan konsisten pada
tombol kirim hero dan dialog.

## Data Flow

Tidak ada perubahan server. Setelah finalize mengembalikan transport-ready:

1. client mengubah `uploadStatus` menjadi `ready`;
2. jika `contextStatus` masih `pending`, client menjalankan
   `waitUntilContextSettled` yang sudah ada;
3. reducer memperbarui `contextStatus` menjadi `ready`, `failed`, atau
   `unavailable`; dan
4. `AttachmentCard` merender spinner atau status terminal dari state tersebut.

Untuk file unsupported, status finalize sudah mengembalikan `unavailable`,
sehingga client tidak menjalankan polling context. Untuk parser failure,
polling mengubah `contextStatus` menjadi `failed`; callback retry yang sudah ada
mengirim retry request dan mengembalikan kartu ke state processing.

## Error Handling

| Kondisi | Tampilan | Perilaku kirim |
|---|---|---|
| Upload/finalisasi berlangsung | Spinner | Disabled |
| MinerU masih parsing | Spinner | Disabled |
| Parsing berhasil | Siap | Mengikuti aturan siap yang ada |
| Parsing gagal | Gagal + Coba lagi | Mengikuti aturan existing; retry tersedia |
| MIME unsupported | Tanpa spinner parsing | Tidak diblokir oleh parsing |
| Upload gagal | Error + Coba lagi | Tidak dapat dikirim sebelum upload berhasil |

Spinner tidak boleh tetap terlihat setelah state terminal gagal, agar pengguna
mengetahui bahwa tindakan yang tersedia adalah retry.

## Pengujian

Test komponen `GovAgentDialog`/`AttachmentCard` harus membuktikan:

1. kartu dalam `uploadStatus: ready` dan `contextStatus: pending` masih
   menampilkan spinner;
2. kartu `contextStatus: failed` menampilkan status gagal dan tombol `Coba lagi`;
3. kartu `contextStatus: unavailable` tidak menampilkan spinner parsing;
4. tombol kirim tetap disabled selama attachment pending; dan
5. attachment yang sudah siap tetap menampilkan status siap.

Unit test readiness yang sudah ada tetap dijalankan untuk memastikan aturan
blocking send tidak berubah.

## File yang Berubah

- `systems/platform/web/components/gov-agent/attachment-card.tsx`: render
  spinner dan retry untuk context failure.
- `systems/platform/web/app/globals.css`: animasi spinner serta gaya disabled
  abu-abu untuk tombol kirim.
- `systems/platform/web/tests/components/gov-agent-attachments.test.tsx`:
  coverage state spinner/retry/unsupported dan disabled send.

