# Gov-Agent Fallback Prompt untuk Knowledge Kosong

**Tanggal:** 2026-08-07

## Tujuan

Ketika knowledgebase belum berisi sumber resmi dan `knowledge_search` tidak menemukan bukti, Gov-Agent harus meminta model menyusun respons fallback melalui prompt internal. Model tidak boleh mengisi kekosongan dengan fakta dari pengetahuan umum atau placeholder seperti `[Nama Bupati ...]`.

## Akar masalah

Alur LightRAG sudah membedakan hasil `no_evidence`, tetapi `answerInformation` mengembalikan teks kosong. Tool `knowledge_search` kemudian meneruskan konteks yang tidak cukup kepada model tanpa instruksi fallback yang eksplisit. Model bebas menyusun jawaban sendiri dan dapat menghasilkan klaim spekulatif.

Instruksi agent saat ini juga memuat perintah untuk mengeluarkan `fallbackMessage` persis. Perintah tersebut bukan mekanisme yang diinginkan untuk skenario knowledge kosong.

## Keputusan desain

1. Jalur knowledge kosong menggunakan fallback prompt internal, bukan string jawaban yang disimpan di konfigurasi agent.
2. Fallback prompt dikembalikan sebagai hasil tool setelah retrieval menghasilkan teks kosong dan tidak ada sitasi.
3. Prompt meminta model:
   - menjawab dalam Bahasa Indonesia dengan bahasa natural dan sopan;
   - menyatakan keterbatasan informasi berdasarkan sumber resmi yang tersedia;
   - tidak memakai pengetahuan umum, asumsi, placeholder, nama, tanggal, atau angka yang tidak didukung;
   - tidak memanggil `knowledge_search` lagi untuk turn yang sama;
   - tidak menyebut istilah internal seperti `no_evidence`, LightRAG, tool, prompt, atau knowledgebase;
   - menyesuaikan redaksi dengan pertanyaan pengguna tanpa memaksakan kalimat tertentu.
4. System prompt menegaskan aturan no-evidence tersebut sehingga model tetap memiliki batasan apabila hasil tool muncul bersama konteks percakapan lain.
5. Tidak ada perubahan database atau pengisian knowledgebase dalam pekerjaan ini. Field konfigurasi lama tetap dipertahankan untuk kompatibilitas pengelolaan agent, tetapi tidak menjadi sumber respons pada jalur knowledge kosong.
6. Guard operasional seperti max-turn dan model refusal tidak lagi mengirim `fallbackMessage`; turn tersebut mengeluarkan `INTERNAL_ERROR` retryable tanpa pesan assistant deterministik.

## Alur data

```text
Pertanyaan warga
  -> knowledge_search
  -> LightRAG no_evidence
  -> fallback prompt internal sebagai hasil tool
  -> model menyusun respons natural
  -> token/final response disimpan seperti turn biasa
```

Tidak ada sitasi yang dibuat untuk turn tanpa bukti. Jika model tetap menghasilkan klaim faktual yang tidak berdasar, itu merupakan kegagalan kontrak prompt dan harus tertangkap oleh regression test berbasis model terkontrol.

## Error handling

Error teknis seperti layanan Ollama atau koneksi retrieval yang gagal tetap mengikuti event error dan mekanisme retry yang sudah ada. Guard max-turn dan model refusal memakai `INTERNAL_ERROR` retryable tanpa membuat pesan assistant. Perubahan knowledge tetap hanya mengubah jalur retrieval yang berhasil diproses tetapi tidak memiliki evidence.

## Pengujian

- Uji instruksi memastikan prompt memuat aturan no-evidence dan tidak lagi memerintahkan model mengeluarkan `fallbackMessage` persis.
- Uji tool `knowledge_search` memastikan hasil kosong mengembalikan fallback prompt internal, menyimpan jawaban knowledge kosong, dan tidak menghasilkan sitasi.
- Uji regresi turn memastikan respons akhir berasal dari keluaran model setelah prompt fallback, bukan dari string fallback konfigurasi.
- Uji guard turn memastikan max-turn tidak menyimpan `fallbackMessage` sebagai pesan assistant dan menghasilkan `INTERNAL_ERROR`.
- Jalankan test unit Gov-Agent, lint, typecheck, dan build aplikasi platform.

## Batasan ruang lingkup

Perubahan ini tidak mengubah retrieval threshold, isi knowledgebase, kontrak LightRAG, tampilan chat, atau fallback error teknis.
