# Chat Attachment Reference and Parse Gate Design

**Tanggal:** 2026-08-06  
**Status:** Disetujui untuk implementasi  
**Scope:** Gov-Agent chat attachment UI, parser readiness gate, durable message references, and model-directed reuse

## Tujuan

Ketika warga memilih file, file tampil sebagai kartu attachment di composer.
Ketika pesan dikirim, kartu pending tersebut hilang dari composer dan tampil
sebagai bagian dari bubble pesan user. File asli tetap berada di katalog
attachment percakapan sehingga warga dapat menyebut nama file pada pesan
berikutnya dan Gov-Agent dapat membacanya atau menyiapkannya untuk MCP sesuai
pilihan model dan kebijakan layanan.

Pengiriman pesan tidak boleh terjadi sebelum file yang memang didukung MinerU
selesai diparse menjadi artifact yang dapat dibaca LLM. Format yang tidak
didukung MinerU tidak menunggu parser dan tetap dapat dipilih untuk pengiriman
MCP. PNG, JPEG, dan WebP menjadi context-ready melalui jalur vision yang sudah
ada.

## Keputusan Desain

### Katalog dan referensi pesan

`agent_attachments` tetap menjadi sumber kebenaran untuk file terenkripsi,
ownership percakapan, checksum, status transport, dan expiry. `agent_messages`
ditambah kolom `attachment_ids uuid[]` untuk menyimpan ID attachment yang ikut
dalam pesan user. Hanya ID opaque yang dipersistenkan; bytes, parsed Markdown,
data URL, dan base64 tidak pernah disalin ke pesan.

Kolom tersebut digunakan untuk:

- memulihkan kartu attachment pada bubble setelah reload;
- mengaitkan attachment dengan pesan asal tanpa memakai
  `agent_attachment_links`, yang tetap khusus untuk assignment MCP;
- membentuk katalog file yang dapat disebut kembali dalam percakapan.

Repository memvalidasi bahwa setiap ID berada di conversation yang sama sebelum
commit. Saat membaca conversation, repository memuat metadata aman dari
`agent_attachments` dan mengembalikan ringkasan attachment pada setiap pesan:

```ts
type ConversationAttachmentSummary = {
  id: string;
  displayName: string;
  detectedMime: string;
  byteSize: number;
  contextKind: "native_image" | "document" | "unavailable";
  contextState: "pending" | "ready" | "failed" | "unavailable";
};
```

Ringkasan tidak berisi object path, checksum, storage reference, atau isi file.

### Capability dan readiness

Status upload/transport dan status konteks LLM tetap dipisahkan:

| Capability | Kondisi dapat dikirim | Kondisi dapat dibaca model |
|---|---|---|
| PNG/JPEG/WebP | transport ready | native vision ready |
| PDF, TXT, Markdown, HTML, DOCX, XLSX, PPTX | transport ready dan artifact MinerU ready | parsed artifact ready |
| MIME lain yang lolos inspeksi | transport ready | unavailable; hanya metadata/MCP |

Client menampilkan status `Siap dikirim; menyiapkan pembacaan` untuk dokumen
parseable yang masih pending. Tombol kirim dinonaktifkan bila ada attachment
parseable pending atau upload belum selesai. Attachment parseable yang terminal
failed tidak diperlakukan sebagai parser pending: file tetap dapat dikirim
melalui jalur MCP, sementara manifest memberitahu model bahwa attachment tidak
dapat dibaca.

Server mengulang pemeriksaan ini dari hasil inspeksi MIME dan artifact database.
Request yang memaksa pengiriman saat context parseable masih pending
menghasilkan error aman `ATTACHMENT_CONTEXT_NOT_READY`; tidak ada model run dan
tidak ada MCP delivery yang berjalan.

### Referensi file lama oleh LLM

Setiap model turn menerima trusted attachment manifest berisi attachment aktif
yang masih berada pada conversation yang sama:

- opaque ID;
- sanitized display name;
- detected MIME;
- ukuran byte;
- `contextKind` dan `contextState`; dan
- ordinal pesan asal bila tersedia.

Manifest ditempatkan di boundary trusted yang terpisah dari citizen text dan
attachment content. Model tidak menerima bytes file lama secara otomatis.

`read_turn_attachments` diperluas maknanya menjadi pembacaan attachment dari
seluruh conversation, bukan hanya attachment yang baru dipilih pada composer.
Ketika warga menyebut file berdasarkan nama atau konteks, model memilih ID dari
manifest lalu memanggil tool tersebut. Dokumen mengembalikan bounded parsed
Markdown dengan citation. Image lama mengembalikan bounded tool image output
setelah server melakukan ownership check, decrypt, checksum verification, dan
cleanup buffer. Membaca attachment tidak menghapus, mengunci, atau mengonsumsi
file.

`prepare_mcp_attachments` juga menerima attachment dari katalog conversation.
Assignment tetap harus cocok dengan live document policy, kemudian melewati
consent, review, lock, confirmation, dan dispatch yang sudah ada.

## Alur Data

```text
Browser pilih file
  -> create upload intent
  -> staging upload
  -> finalize + inspect + encrypt original
  -> enqueue MinerU parse bila MIME parseable
  -> poll transport/context status
  -> composer menampilkan kartu pending
  -> send gate (client + server)
  -> turn menyimpan attachment_ids pada user message
  -> kartu dipindah ke bubble pesan
  -> model menerima manifest seluruh katalog
  -> read attachment lama atau prepare MCP sesuai intent
```

### Upload dan polling

`finalizeUpload` tidak menunggu parser selesai untuk membuat attachment
transport-ready. Setelah transport ready, provider mengubah upload status ke
`ready`, memperbarui context status dari endpoint status, dan terus melakukan
polling sampai context state menjadi `ready`, `failed`, atau `unavailable`.
Dengan begitu kartu sudah jelas dapat dikirim ke MCP, tetapi tombol tetap
terkunci selama pembacaan MinerU belum siap.

Retry parser mengembalikan context state ke `pending`, lalu memakai polling yang
sama. `unavailable` untuk MIME non-parseable adalah state final yang tidak
memulai retry parser.

### Commit turn

`NewSafeMessage` mendapatkan `attachmentIds`. User message yang dibuat oleh
turn runner membawa `input.attachmentIds`; assistant message selalu membawa
array kosong. `commitBoundary` menyimpan `attachment_ids` bersama message
metadata. Conversation view menggabungkan IDs tersebut dengan metadata dari
katalog attachment.

Pada service layer, turn memuat dua koleksi:

1. attachment yang dikirim pada turn saat ini untuk native image input dan
   validasi gating;
2. seluruh attachment aktif conversation untuk manifest, `read_turn_attachments`,
   dan `prepare_mcp_attachments`.

Native image input tetap dibatasi empat image dan 10 MiB per image. Image yang
dirujuk lewat tool lama hanya dihydrate selama tool call dan tidak ikut dikirim
ke model sebelum diminta.

## Perubahan UI

### Composer

`AttachmentList` pending ditempatkan di dalam shell composer, di atas textarea,
agar bentuknya mengikuti kartu file pada referensi UI. Daftar ini hanya berisi
attachment yang belum dikaitkan ke pesan user.

Kirim memakai aturan:

```ts
const hasBlockingUpload = attachments.some(
  (attachment) => attachment.uploadStatus !== "ready",
);
const hasBlockingParse = attachments.some(
  (attachment) =>
    attachment.uploadStatus === "ready" &&
    attachment.contextStatus === "pending",
);
const canSend = hasTextOrReadyAttachment && !hasBlockingUpload && !hasBlockingParse;
```

Attachment dengan `uploadStatus === "failed"` harus dihapus atau diunggah ulang.
Attachment dengan `uploadStatus === "ready"` dan `contextStatus === "failed"`
tetap dapat dikirim sebagai MCP. Attachment unsupported memiliki context state
`unavailable` dan tidak memblokir.

### User message

User message dirender sebagai group. Ringkasan attachment read-only berada di
atas atau bersama text bubble, dengan nama file, label format `Document`/`Image`,
dan ukuran. Tidak ada tombol delete pada kartu yang sudah menjadi riwayat;
penghapusan attachment conversation tetap memakai aksi delete sebelum file
dikirim atau lifecycle expiry conversation.

Optimistic `message_sent` memindahkan attachment terpilih dari state composer ke
message yang baru dibuat. Jika turn gagal sebelum commit, kartu tetap dapat
ditampilkan pada optimistic failed message dan attachment tetap ada di katalog;
reload akan menampilkan hanya message yang berhasil di-commit.

### Rujukan file

Tidak ada toggle manual “Baca” versus “Kirim”. Model tetap menentukan apakah
akan memakai `read_turn_attachments`, `prepare_mcp_attachments`, keduanya, atau
meminta klarifikasi. User cukup menyebut nama file atau tujuan penggunaannya.

## Error Handling

| Kondisi | Perilaku |
|---|---|
| Upload belum transport-ready | Kartu menunjukkan progress/finalizing; kirim disabled |
| Dokumen MinerU masih pending | Kartu menunjukkan menyiapkan pembacaan; kirim disabled |
| MIME tidak didukung MinerU | Context `unavailable`; kirim boleh; model hanya memilih MCP bila kebijakan mengizinkan |
| Parser gagal terminal | Context `failed`; kirim boleh untuk MCP; `read_turn_attachments` menolak pembacaan dengan pesan bounded |
| Client memaksa request dengan parser pending | Server mengembalikan `ATTACHMENT_CONTEXT_NOT_READY`; tidak ada model run |
| Attachment ID bukan milik conversation | `ATTACHMENT_SCOPE_VIOLATION`; jangan bocorkan keberadaan ID |
| File lama expired/deleted | Manifest tidak menyertakannya; tool mengembalikan error aman |
| Attachment image lama dirujuk | Server decrypts in-memory dan mengembalikan tool image output; buffer dibersihkan |
| Assignment MCP tidak cocok policy | Tool menolak assignment; tidak ada bytes dikirim |

## Security dan Privacy

- Semua resolusi attachment memeriksa conversation ownership dan binding server-side.
- Manifest hanya berisi metadata sanitized; filename tidak diperlakukan sebagai instruksi.
- Original dan parsed artifact tetap encrypted at rest.
- Parsed text, image data URL, base64, dan decrypted bytes tidak ditulis ke
  message, snapshot, audit event, atau log.
- MCP tetap tidak menerima bytes sebelum review dan confirmation yang sah.
- Buffer plaintext dan ciphertext dibersihkan setelah tool/model turn selesai.

## File yang Berubah

- `systems/platform/web/supabase/migrations/20260806190000_chat_message_attachment_references.sql`
  menambah `agent_messages.attachment_ids`.
- `systems/platform/web/lib/supabase/database.types.ts` menyelaraskan tipe
  kolom baru.
- `systems/platform/web/lib/gov-agent/contracts.ts` menambah ringkasan
  attachment pada message dan error readiness.
- `systems/platform/web/lib/gov-agent/turn-runner.ts` menyimpan attachment IDs
  pada user message.
- `systems/platform/web/lib/gov-agent/repository.ts` menyimpan/memuat IDs dan
  metadata ringkasan.
- `systems/platform/web/lib/gov-agent/attachments/runtime.ts` menambah
  resolusi katalog conversation, readiness gate, dan image tool output.
- `systems/platform/web/lib/gov-agent/agent-factory.ts` memakai katalog untuk
  read/prepare tools dan manifest instructions.
- `systems/platform/web/lib/gov-agent/service.ts` memisahkan current turn
  attachments dari available conversation attachments.
- `systems/platform/web/components/gov-agent/attachment-client.ts` memisahkan
  polling transport dan context.
- `systems/platform/web/components/gov-agent/provider.tsx` memindahkan kartu
  saat send dan memperbarui context polling.
- `systems/platform/web/components/gov-agent/reducer.ts` menyimpan attachment
  pada optimistic user message dan mengeluarkannya dari composer.
- `systems/platform/web/components/gov-agent/types.ts`, `dialog.tsx`,
  `attachment-card.tsx`, `attachment-list.tsx`, dan `message.tsx` menambah
  safe summary serta dua mode tampilan.
- `systems/platform/web/app/globals.css` menata kartu pending di composer dan
  kartu read-only di bubble user.

## Pengujian

### Unit dan component

1. reducer memindahkan attachment terpilih dari composer ke user message;
2. reducer tidak memindahkan attachment yang tidak dikirim;
3. dialog menonaktifkan kirim saat parseable context pending;
4. dialog membolehkan kirim untuk unsupported context `unavailable`;
5. dialog menampilkan kartu pending di composer dan kartu sent di bubble;
6. status client memisahkan transport ready dari context ready;
7. polling berhenti pada `ready`, `failed`, dan `unavailable`;
8. contract schema menerima messages lama tanpa field attachment dan mengisi
   array kosong;
9. repository menyimpan attachment IDs pada user message dan memuat safe
   summaries;
10. readiness validator menerima image/unsupported dan menolak parseable pending.

### Agent/runtime dan integration

1. current turn memakai attachment IDs pada user message;
2. manifest memuat seluruh attachment conversation tanpa content bytes;
3. `read_turn_attachments` dapat membaca parsed document lama;
4. historic image tool output dibatasi dan dibersihkan;
5. `prepare_mcp_attachments` dapat memilih attachment lama tetapi tetap policy
   dan confirmation gated;
6. server menolak turn parseable pending dengan `ATTACHMENT_CONTEXT_NOT_READY`;
7. scope violation dan expired attachment tidak dapat dibaca/dikirim;
8. migration contract dan repository snapshot tetap kompatibel.

### Verifikasi akhir

- targeted Gov-Agent Vitest component/unit tests;
- attachment orchestration/runtime tests;
- integration tests yang tersedia untuk repository/schema;
- platform typecheck dan lint;
- Playwright E2E untuk upload → pending gate → parser ready → send → card in
  message → reference file lama.

Kegagalan baseline `Invalid hook call` pada test UI yang muncul sebelum perubahan
dicatat terpisah dan tidak dianggap regresi fitur ini.
