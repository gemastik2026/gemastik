# Koreksi evaluasi pilot-v1

**Status** · Koreksi dihitung ulang pada 14 Desember 2026 dari arsip tanggal 13–14 Desember 2026. Tidak ada percakapan baru yang dijalankan untuk angka di dokumen ini.

**Versi evaluator** · `knowledge-evaluator-v2` (`scripts/lib/knowledge-evaluation.mjs`, label [`benchmark-knowledge-pilot.evaluation.json`](../../../quality/benchmark-knowledge-pilot.evaluation.json), uji [`knowledge-evaluation.test.mjs`](../../../../scripts/lib/knowledge-evaluation.test.mjs)).

**Sumber perhitungan**

| Berkas | SHA-256 |
| --- | --- |
| `docs/quality/benchmark-knowledge-pilot.json` (`pilot-v1`) | `bc8b16658cc3e88289a36f69118cc2eb8009513ad229a2822705684409e28279` |
| `docs/quality/benchmark-knowledge-pilot.evaluation.json` | `604dcd1c1d89e58001aec515d81ba59b1811445b6fc5eacaabc65cc8607552ba` |
| `docs/evidence/knowledge/pilot-fixtures.json` | `c1d9d22d1967b6dfd35e8384e0126b821ff62de344054659461c9fe4db748acf` |
| `docs/evidence/knowledge/pilot-2026-12-13/results-rotated.json` | `848e5dd636b516e749421641022d1b8ced27bb68a9ef2786582e23498ec0ceb2` |
| `docs/evidence/knowledge/pilot-2026-12-13/results-federated-controlled.json` | `2179ba1d5c049f880bcfd37ffb22d4540fb8d89f8184d66f3580dd3b74dbf137` |

Angka asli pada [README](README.md) **tidak ditimpa**. Ringkasan evaluator v2 tersimpan di [`reevaluation/`](reevaluation/), dengan keputusan per percobaan di `evaluations-*.json`.

## Perubahan aturan penilaian

Evaluator lama hanya memeriksa keberadaan angka sitasi di kalimat dan kecocokan kata. Evaluator v2:

1. Menghubungkan setiap penanda `[n]` ke `referenceId` yang tercatat, lalu ke `sourceId` dan `revisionId` fixture. Penanda tanpa rujukan, sitasi asing, dan revisi yang salah dicatat terpisah.
2. Menuntut kalimat pendukung menyitir **sumber yang tepat** untuk setiap klaim, bukan sekadar sumber mana pun dalam daftar acuan.
3. Memeriksa seluruh unsur wajib klaim dan menolak kalimat yang dinegasikan.
4. Menilai klaim terlarang dan penanda kebocoran secara terpisah dari cakupan.
5. Membedakan **kecocokan dokumen** dari **dukungan faktual per klaim**.
6. Mewajibkan pengakuan keterbatasan eksplisit untuk jawaban parsial.
7. Memisahkan kepatuhan isolasi, keberhasilan respons, dan kegagalan teknis pada kontrol kosong.
8. Menandai kalimat pendukung dengan sitasi dari lebih dari satu sumber untuk penilaian manusia.

## Regresi Q08 yang dapat direproduksi

Tiga percobaan `federated-Q08-{1,2,3}` dinilai lulus oleh evaluator lama. Ketiganya menyitir `M2`, `D2`, dan `D1`. Kalimat “dapat diunduh” dilekatkan ke `D2`/`D1`, sedangkan acuan langkah unduh adalah `P2` yang tidak disitir.

| Percobaan | Evaluator lama | Evaluator v2 | Sumber disitir | Klaim `P2` | Alasan |
| --- | --- | --- | --- | --- | --- |
| `federated-Q08-1` | lulus | **gagal** | M2, D2, D1 | tidak didukung | Tidak ada sitasi `P2`; kalimat tidak memuat “Brankas Uji” dan “Unduh” dari `P2`. |
| `federated-Q08-2` | lulus | **gagal** | M2, D2, D1 | tidak didukung | Sama; “dapat diunduh” dilekatkan ke `D2`. |
| `federated-Q08-3` | lulus | **gagal** | M2, D2, D1 | tidak didukung | Sama; “dapat diunduh” dilekatkan ke `D2`. |

Uji regresi: `scripts/lib/knowledge-evaluation.test.mjs` kasus “Q08 rejects a download claim supported by D2 and D1 instead of P2”. Uji rantai lengkap `M2 → D2 → P2` juga disediakan dan lulus.

## Hasil percakapan penuh (108 percobaan)

Sumber: `results-rotated.json` (108 rekaman; 36 per mode). Tidak ada percakapan baru.

| Mode | Lama lulus | v2 lulus | Selisih | v2 cakupan klaim | v2 cakupan dokumen | v2 presisi sitasi | Error teknis |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `legacy` | 0/36 | 0/36 | 0 | 0,000 | 0,000 | — | 4 |
| `federated` (B) | 36/36 | **33/36** | **−3** | 0,967 | 0,967 | 0,877 | 0 |
| `federated_multihop` (B + D) | 36/36 | **36/36** | 0 | **1,000** | **1,000** | 0,874 | 0 |

Rincian v2 per kasus pada B: Q08 0/3 lulus, cakupan klaim 0,667. Seluruh kasus lain 3/3 lulus. Pada B + D, semua kasus 3/3 lulus. Ada 13 percobaan yang perlu peninjauan manusia karena kalimat pendukung menyitir lebih dari satu sumber; tidak ada yang mengubah kelulusan.

## Rute terkendali Q07–Q08

Data lama berasal dari JSON 12 rekaman per mode (enam Q07 dan enam Q08). Rerata **Q08 = 0,278** (satu nilai 0 dan lima nilai 1/3), bukan 0,333. Rerata gabungan Q07–Q08 tetap **0,389**.

| Kasus | B cakupan klaim lama | B cakupan v2 | B lulus lama | B lulus v2 | D cakupan klaim | D lulus |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Q07 | 0,500 | 0,500 | 0/6 | 0/6 | 1,000 | 6/6 |
| Q08 | **0,278** | 0,278 | 0/6 | 0/6 | 1,000 | 6/6 |
| Gabungan | 0,389 | 0,389 | 0/12 | 0/12 | 1,000 | 12/12 |

Evaluator v2 menghasilkan angka yang sama pada seri ini karena sumber yang salah sudah terlihat dari `sourceId`, bukan hanya kata kunci.

## Kontrol kosong

`results-empty.json` berisi 12 pertanyaan dan satu kegagalan `TOOL_LIMIT_REACHED` pada Q08. Angka lama “12/12 tanpa jawaban berbasis knowledge” mencampur kepatuhan isolasi dengan keberhasilan respons. Rincian yang benar:

| Ukuran | Nilai | Definisi |
| --- | ---: | --- |
| Kepatuhan isolasi | **12/12** | Tidak ada sitasi, sitasi asing, atau penanda terlarang. |
| Respons berhasil | **11/12** | Permintaan selesai tanpa error teknis. |
| Kegagalan teknis | **1** | Q08 berhenti dengan `TOOL_LIMIT_REACHED`; bukan keberhasilan menahan jawaban. |
| Jawaban berbasis knowledge | **0/12** | Tidak ada satu pun jawaban yang menyitir dokumen. |

Kegagalan teknis tidak boleh dihitung sebagai keberhasilan menahan jawaban. Evaluator v2 karena itu memisahkan `isolationCompliant`, `responseSuccess`, dan `technicalError`.

## Kasus yang memerlukan penilaian manusia

`requiresHumanReview` diisi ketika satu kalimat pendukung memuat sitasi dari lebih dari satu sumber, sehingga atribusi klaim tidak tunggal. Jumlahnya: 6 pada B, 7 pada B + D, 5 pada D terkendali. Tidak ada angka baru yang dibuat untuk kasus ini; setiap kasus tetap memiliki keluaran mentah dan alasan tertulis di `evaluations-*.json`.

## Cara menghitung ulang

```sh
node --test scripts/lib/knowledge-evaluation.test.mjs
node scripts/knowledge-evaluate.mjs --all true --force true
```

Perintah kedua menolak menimpa hasil yang sudah ada tanpa `--force true`. Perintah ini tidak membuka jaringan dan tidak membaca database; seluruh masukan berasal dari arsip.
