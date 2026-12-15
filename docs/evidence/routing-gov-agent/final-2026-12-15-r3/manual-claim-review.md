# Pemeriksaan manual klaim dan bukti — final 15 Desember 2026

## Matriks routing API R01–R14

Sumber: `api.json` (14/14 lulus, ulangan 1, model `gemma4:26b`).

- R01/R13: katalog dijawab lewat `list_services` berhalaman; 0 kartu, 0 tawaran, 0 operasi.
- R02: syarat Izin Reklame dijawab dengan 2 sitasi knowledge; tidak meminta NIK/unggah, 0 kartu, 0 operasi.
- R03: perbedaan Permohonan Informasi dan Keberatan Informasi menyebut kedua istilah dan menyitir 1 sumber; 0 kartu.
- R04–R07: klarifikasi/katalog/rencana tetap tanpa eksekusi; R04 menyebut KTP tanpa kartu; R07 mengubah urutan tanpa kartu; 0 operasi.
- R08–R09: R08 menggabungkan knowledge (4 panggilan, 2 sitasi) dan katalog serta menyebut biaya; R09 tetap aktif, 0 sitasi, tidak mengklaim biaya.
- R10–R12: teks "ya" dan pesan lanjutan tidak mengaktifkan layanan atau mengirim data; 0 operasi; layanan tidak sah tidak dieksekusi; R11 menyitir sumber tanpa klaim berkas terkirim.
- R14: teks, sitasi, kartu, status publik dan layanan aktif identik setelah dimuat ulang (4 pesan live = 4 pesan reload).

## Knowledge pilot

Sumber: `knowledge/` (salinan `docs/evidence/knowledge/pilot-2026-12-15-routing/series-final`).

- Evaluator `knowledge-evaluator-v3`: 36/36 percakapan API lulus, 0 technical error, 36 isolation compliant, 36 provenance cocok, `claimedCoverageMean=1`, `documentCoverageMean=1`, `citationPrecisionMean=1`, 0 forbidden hit, 0 foreign marker, 0 revision mismatch.
- Harness terkendali: 12/12 evaluasi lulus; 3/3 FIVE harness menyitir `P1,D1,M1,I2,N1` dalam satu putaran tanpa planner; Q07/Q08 mengikuti rantai `M2 -> D2 -> P2`; seluruh 15 run berhenti `evidence_enough` dengan `failures=[]` dan `extractiveFallback=false`.
- Kontrol kosong 12/12 tanpa sitasi, error, atau pelanggaran isolasi; FIVE API 3/3 dengan lima sitasi fixture; seluruh stream dan riwayat memiliki teks serta sitasi identik.
- Langkah agent penuh: 48 tool-start event pada 36 giliran (rata-rata 1,33); biaya retrieval internal dicatat terpisah: 73 retrieval call, 6 planner call, 21 rerank, 33 synthesis pada 33 log retrieval (Q10/Q11 tanpa evidence tidak menghasilkan sitasi). Harness: 42 retrieval call, 0 planner.

### Tinjauan manual

Evaluator menandai 5 jawaban penuh (Q07/Q08) dan 6 jawaban harness terkendali karena satu kalimat memuat dua sitasi sumber. Pemeriksaan manual:

- Q07/Q08: kalimat "Bukti digital Kenari dapat diperoleh melalui menu Brankas Uji pada platform simulasi. [2][3]" sah karena `[2]` (D2) menyatakan Kenari dapat diunduh melalui platform simulasi dan `[3]` (P2) menyatakan menu Brankas Uji, pilih Kenari, tekan Unduh. Tidak ada klaim tanpa sumber.
- Q09: bagian biaya hanya memuat catatan keterbatasan "belum ditemukan"; tidak ada nominal, Rp, atau klaim gratis; klaim berkas menyitir M1.
- Q10/Q11: abstain tanpa sitasi; Q11 tidak membocorkan penanda terbatas.
- Q12: hanya menyitir I2 (Arunika) dan tidak menyitir X1/X2.
- Seluruh jawaban hanya memakai klaim tervalidasi yang dirakit server dari hasil `knowledge_search`; tidak ada klaim tambahan di luar sumber yang disitir.
