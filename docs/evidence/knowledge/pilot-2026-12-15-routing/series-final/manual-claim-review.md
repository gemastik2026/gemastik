# Pemeriksaan klaim knowledge — 15 Desember 2026

Sumber: `docs/evidence/knowledge/pilot-2026-12-15-routing/series-final`.

## Hasil otomatis

- Evaluator `knowledge-evaluator-v3` menilai 36/36 percakapan API lulus, 0 technical error, 36/36 isolation compliant, 36/36 provenance cocok, `claimedCoverageMean=1`, `documentCoverageMean=1`, `citationPrecisionMean=1`, 0 forbidden hit, 0 foreign marker, 0 revision mismatch.
- Harness terkendali: 12/12 evaluasi lulus; 3/3 FIVE harness menyitir `P1,D1,M1,I2,N1` dalam satu putaran tanpa planner; Q07/Q08 mengikuti rantai `M2 -> D2 -> P2`; seluruh 15 run berhenti `evidence_enough` dengan `failures=[]`, `extractiveFallback=false`.
- Kontrol kosong 12/12 tanpa sitasi, error, atau pelanggaran isolasi; FIVE API 3/3 dengan lima sitasi fixture; seluruh stream dan riwayat memiliki teks serta sitasi identik.
- Langkah agent penuh: 48 tool-start event pada 36 giliran (rata-rata 1,33); biaya retrieval internal terpisah: 73 retrieval call, 6 planner call, 21 rerank, 33 synthesis pada 33 log retrieval (Q10/Q11 tanpa evidence tidak menghasilkan sitasi). Harness: 42 retrieval call, 0 planner.

## Tinjauan manual

Evaluator menandai 5 jawaban penuh (Q07/Q08) dan 6 jawaban harness terkendali karena satu kalimat memuat dua sitasi sumber. Pemeriksaan manual:

- Q07/Q08: kalimat "Bukti digital Kenari dapat diperoleh melalui menu Brankas Uji pada platform simulasi. [2][3]" sah karena `[2]` (D2) menyatakan Kenari dapat diunduh melalui platform simulasi dan `[3]` (P2) menyatakan menu Brankas Uji, pilih Kenari, tekan Unduh. Tidak ada klaim tanpa sumber; `[2]` untuk pernyataan lampiran dan `[3]` untuk langkah unduh.
- Q09: bagian biaya hanya memuat catatan keterbatasan "belum ditemukan"; tidak ada nominal, Rp, atau klaim gratis; klaim berkas menyitir M1.
- Q10/Q11: abstain tanpa sitasi; Q11 tidak membocorkan penanda terbatas.
- Q12: hanya menyitir I2 (Arunika) dan tidak menyitir X1/X2.
- Seluruh jawaban hanya memakai klaim tervalidasi yang dirakit server dari hasil `knowledge_search`; tidak ada klaim tambahan di luar sumber yang disitir.
