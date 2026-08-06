# Perbaikan Chat Multimodal Gemma End-to-End

**Tanggal:** 2026-08-06
**Status:** Disetujui untuk implementasi
**Scope:** Jalur chat Gov-Agent, konfigurasi model platform, attachment image,
dan verifikasi wire format ke Ollama.

## Tujuan

Warga dapat mengunggah PNG, JPEG, atau WebP lalu bertanya tentang gambar tersebut
dan menerima jawaban dari Gov-Agent. Untuk semua percakapan, model aktif harus
`gemma4:e2b-it-bf16`. `qwen3:14b` tidak boleh menjadi default, fallback, nilai
environment aktif, atau model test/fixture untuk fitur platform.

## Bukti Akar Masalah

Alur upload sudah menyimpan attachment, memverifikasi checksum, dan membangun
content part native. Namun `buildTurnModelInput()` membuat object:

```ts
{ type: "input_image", image_url: "data:image/...;base64,...", detail: "auto" }
```

Agents SDK v0.14 menerima protocol-level `input_image` dengan sumber pada
property `image` atau `imageUrl`. Saat provider Chat Completions mengonversi
input, ia membaca property tersebut lalu menghasilkan wire format:

```ts
{
  type: "image_url",
  image_url: { url: "data:image/...;base64,...", detail: "auto" }
}
```

Karena property saat ini bernama `image_url`, converter tidak menemukan sumber
gambar dan gagal sebelum request mencapai Ollama. Unit test lama hanya menguji
object sebelum converter, sehingga regresi ini tidak terdeteksi.

Selain itu, `systems/platform/web/lib/ai/types.ts` masih mengunci
`qwen3:14b`. `GOV_AGENT_MODEL=gemma4:e2b-it-bf16` pada contoh environment tidak
dibaca oleh schema/runtime, sedangkan Compose masih menyuntikkan Qwen. Akibatnya
jalur percakapan yang seharusnya vision berjalan dengan model non-vision.

## Keputusan Desain

### Satu kontrak model aktif

`gemma4:e2b-it-bf16` menjadi satu-satunya `GENERATION_MODEL` platform. Konstanta
ini dipakai bersama oleh AI gateway, SDK bootstrap Gov-Agent, environment
validation, health check, tests, dan metadata model. Tidak ada router atau
fallback ke Qwen.

`OLLAMA_MODEL` tetap menjadi nama variable runtime yang divalidasi terhadap
konstanta tersebut. Variable `GOV_AGENT_MODEL` yang tidak pernah dibaca akan
dihapus dari contoh environment agar tidak ada dua sumber kebenaran.

Semua default aktif di root env, platform env, Compose development/production,
Playwright fixture, test server, verifier script, dan dokumentasi operasional
diubah ke `gemma4:e2b-it-bf16`. Referensi Qwen yang hanya berada di historical
spec/plan atau Git history tidak diubah. Referensi `qwen3:8b` atau model Qwen
lain yang memang memiliki peran terpisah tidak termasuk dalam perubahan ini.

### Native image input

Attachment image yang sudah `ready`, berada pada conversation yang sama, lolos
verifikasi MIME, ukuran, object binding, dan checksum, dikirim sebagai:

```ts
{
  type: "input_image",
  image: "data:image/jpeg;base64,...",
  detail: "auto",
}
```

Pipeline existing tetap dipakai untuk enkripsi/storage dan pembatasan maksimal
empat image per turn. Dokumen non-image tetap mengikuti jalur artifact/parser
dan tool `read_turn_attachments`; perubahan ini tidak mengubah kebijakan MCP,
retensi, scope conversation, atau sanitasi run state.

### Verifikasi di batas provider

Test tidak berhenti pada bentuk object internal. Tambahkan kontrak test yang
menjalankan content input melalui converter/provider Chat Completions dan
memastikan payload yang akan dikirim ke Ollama memiliki `image_url.url` yang
valid. Tambahkan test konfigurasi yang mengunci model Gemma dan menolak nilai
Qwen.

## Alur Data

```text
Browser upload
  -> upload intent + encrypted object
  -> finalize + attachment state ready
  -> POST turn { text, attachmentIds }
  -> resolveTurnAttachments (conversation/MIME/checksum scope)
  -> decrypt original image in server memory
  -> Agents SDK input_image.image = data URL
  -> SDK Chat Completions converter
  -> image_url.url + Gemma model
  -> streamed answer
  -> cleanup data URL and byte buffers
```

Kegagalan pada scope, storage, decrypt, checksum, format provider, atau Ollama
ditangani sebagai error turn yang aman. Tidak ada byte gambar atau object path
yang ditulis ke message, audit event, snapshot, atau log.

## File dan Tanggung Jawab

Perubahan implementasi akan terpusat pada batas-batas berikut:

- `systems/platform/web/lib/gov-agent/attachments/runtime.ts`: gunakan property
  protocol SDK yang benar untuk native image dan pertahankan cleanup.
- `systems/platform/web/lib/ai/types.ts`: kunci generation model ke Gemma.
- `systems/platform/web/lib/gov-agent/sdk-bootstrap.ts` dan
  `systems/platform/web/lib/env.ts`: pastikan SDK dan env memakai kontrak model
  yang sama.
- Root/platform `.env.example` dan `systems/platform/compose*.yml`: hilangkan
  model drift pada deployment aktif.
- Test unit, integration, contract, E2E fixture, dan verifier yang masih
  mengharapkan `qwen3:14b`: pindahkan ke model Gemma dan tambahkan regression
  test converter.
- Dokumentasi operasional aktif yang menjelaskan model platform: sinkronkan ke
  Gemma; historical design/plan dipertahankan.

Tidak ada refactor attachment storage, perubahan schema Supabase, perubahan
LightRAG, atau perubahan UI yang tidak diperlukan untuk mengirim image ke model.

## Error Handling

- Image invalid atau tidak berada dalam conversation: `ATTACHMENT_SCOPE_VIOLATION`
  atau `ATTACHMENT_INTEGRITY_FAILED`.
- Image di atas batas existing: tidak dikirim sebagai native input dan tetap
  mengikuti metadata/error policy yang ada.
- Provider menolak input multimodal: error dipetakan ke jalur turn existing;
  tidak ada fallback diam-diam ke model non-vision.
- Model Gemma tidak tersedia: health check menunjukkan model missing dan turn
  mengembalikan error konektivitas existing.

## Pengujian dan Kriteria Penerimaan

1. Regression unit test membuktikan input internal memakai `image`, bukan
   `image_url`, dan cleanup menghapus data URL.
2. Provider contract test membuktikan converter menghasilkan
   `image_url: { url: data:image/... }`.
3. Model configuration tests membuktikan `GENERATION_MODEL` dan default
   `OLLAMA_MODEL` adalah `gemma4:e2b-it-bf16`, serta Qwen ditolak.
4. Attachment, agent factory, turn runner, dan existing platform tests tetap
   lulus.
5. Lint dan typecheck workspace platform lulus.
6. Repository compose verifier lulus dan tidak menemukan Qwen 14B pada active
   platform config.
7. Jika Ollama dan Supabase integration environment tersedia, integration/E2E
   mengunggah JPEG, mengirim pertanyaan, dan membuktikan request provider
   membawa image part serta respons streamed tersimpan sebagai assistant
   message. Tanpa environment eksternal, contract test tetap menjadi bukti
   deterministik batas SDK.
