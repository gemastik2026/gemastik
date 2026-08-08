# Gov-Agent: LLM-generated response for empty retrieval

**Tanggal:** 2026-08-09

## Tujuan

Ketika `knowledge_search` tidak menemukan bukti resmi, Gov-Agent harus meminta
LLM menyusun respons Bahasa Indonesia yang natural dan sopan. Sistem tidak boleh
mengembalikan kalimat fallback deterministik sebagai jawaban assistant.

## Keputusan desain

1. Semua pertanyaan informasi menggunakan jalur agent yang sama. Direct call ke
   `answerInformation` dari `turn-runner` dihapus; `knowledge_search` tetap
   dipaksa sebagai tool pertama untuk pertanyaan informasi.
2. Jika retrieval mengembalikan `{ text: "", citations: [] }`, tool
   `knowledge_search` mengembalikan `NO_EVIDENCE_FALLBACK_PROMPT` sebagai hasil
   internal ke LLM.
3. Jika `answerInformation` melempar `RETRIEVAL_EMPTY`, tool memperlakukannya
   sebagai hasil tanpa bukti yang sama: status tool diselesaikan, state jawaban
   knowledge dikosongkan, lalu prompt fallback dikembalikan ke LLM.
4. Prompt fallback melarang pengetahuan umum, asumsi, placeholder, dan klaim
   nama/tanggal/angka/jabatan/status yang tidak terverifikasi. Prompt juga
   melarang pemanggilan `knowledge_search` ulang serta penyebutan istilah
   internal kepada warga.
5. Respons assistant yang disimpan hanya berasal dari keluaran model setelah
   prompt fallback. Tidak ada string jawaban deterministik dari konfigurasi
   agent pada jalur ini.
6. Jika LLM gagal setelah menerima prompt fallback, sistem mempertahankan error
   `OLLAMA_UNAVAILABLE` yang dapat di-retry. Tidak ada fallback deterministik.

## Data flow

```text
Pertanyaan informasi
  -> agent dengan toolChoice=knowledge_search
  -> knowledge_search -> LightRAG
  -> evidence tersedia: token/sitasi -> respons model biasa
  -> evidence kosong: NO_EVIDENCE_FALLBACK_PROMPT -> respons natural LLM
  -> LLM gagal: OLLAMA_UNAVAILABLE (retryable)
```

Routing workflow, status, lampiran, dan mutation tetap menggunakan jalur agent
yang ada. Perubahan ini tidak mengubah database, kontrak LightRAG, atau schema
percakapan.

## Error handling

`RETRIEVAL_EMPTY` bukan error yang ditampilkan kepada warga pada jalur
knowledge-search; ia dinormalisasi menjadi hasil tanpa bukti agar model dapat
menjawab secara natural. Error koneksi/retrieval lain tetap mengikuti pemetaan
error yang sudah ada. Error model setelah prompt fallback tetap diklasifikasikan
sebagai `OLLAMA_UNAVAILABLE` dan dapat dicoba ulang.

## Pengujian

- Uji agent memastikan `RETRIEVAL_EMPTY` menghasilkan fallback prompt dan tidak
  melempar exception ke turn runner.
- Uji turn memastikan pertanyaan informasi tidak lagi memanggil
  `answerInformation` secara langsung, melainkan mengirim tool call ke model.
- Uji model terkontrol memastikan keluaran assistant berasal dari respons model
  setelah fallback prompt dan bukan dari `fallbackMessage` konfigurasi.
- Uji failure memastikan kegagalan model setelah prompt menghasilkan
  `OLLAMA_UNAVAILABLE` yang retryable.
- Jalankan focused Gov-Agent tests, typecheck, lint, dan smoke test browser.

## Batasan

Perubahan ini tidak menjamin LLM selalu menghasilkan redaksi yang ideal; guard
prompt dan test terkontrol memastikan batasan sumber tetap eksplisit. Retrieval
yang benar-benar unavailable tetap error teknis dan tidak diperlakukan sebagai
tidak adanya bukti.
