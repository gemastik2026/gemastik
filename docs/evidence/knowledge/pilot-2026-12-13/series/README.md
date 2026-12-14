# Identitas seri bukti pilot

Setiap seri di bawah adalah kelompok terpisah. **Jangan menjumlahkan** JSON dan NDJSON dari seri yang sama, dan jangan menjumlahkan seri `controlled-json6-ndjson6` dengan `controlled-json12-ndjson12`.

| Identitas | Berkas | Rekaman | Hubungan | Status |
| --- | --- | ---: | --- | --- |
| `full-conversation-v1` | [`../results-rotated.json`](../results-rotated.json) + tiga `results-<mode>.json` + tiga `cases-<mode>.ndjson` | 108 | 36 per mode; pecahan dan ringkasan dibangun ulang dari rotated | **Acuan** untuk tiga mode historis |
| `controlled-reference-json12` | [`../results-federated-controlled.json`](../results-federated-controlled.json), [`../results-multihop-controlled.json`](../results-multihop-controlled.json) | 12 per mode | JSON 12 rekaman; dipakai mereproduksi tabel lama | **Acuan** rute terkendali |
| `controlled-reference-ndjson6` | [`../cases-federated-controlled.ndjson`](../cases-federated-controlled.ndjson), [`../cases-multihop-controlled.ndjson`](../cases-multihop-controlled.ndjson) | 6 per mode | Enam `runId` bertabrakan dengan JSON, tetapi **tidak ada `conversationId` yang sama**; eksekusi terpisah | Dipertahankan terpisah |
| `controlled-live-json6` | [`controlled-json6-ndjson6/results-federated-controlled.json`](controlled-json6-ndjson6/results-federated-controlled.json), [`...multihop...`](controlled-json6-ndjson6/results-multihop-controlled.json) | 6 per mode | Salinan JSON dari eksekusi 6 putaran; satu `conversationId` bertabrakan dengan NDJSON | Dipertahankan terpisah |
| `controlled-live-ndjson6` | [`controlled-json6-ndjson6/cases-federated-controlled.ndjson`](controlled-json6-ndjson6/cases-federated-controlled.ndjson), [`...multihop...`](controlled-json6-ndjson6/cases-multihop-controlled.ndjson) | 6 per mode | Format NDJSON dari eksekusi yang sama dengan `controlled-live-json6` | Dipertahankan terpisah |
| `controlled-archive-json12-ndjson12` | [`controlled-json12-ndjson12/`](controlled-json12-ndjson12/) | 12 per mode | JSON dan NDJSON berbagi seluruh `conversationId`: dua format untuk 12 eksekusi yang sama | Arsip format, bukan seri tambahan |
| `debug-federated-10` | [`debug-federated-10/`](debug-federated-10/) | 10 | JSON dan NDJSON berbagi seluruh `conversationId`; percobaan awal sebelum pilot | Eksploratif, tidak diskor |
| `empty-control` | [`../results-empty.json`](../results-empty.json) | 12 | Satu percobaan per kasus tanpa dokumen | Kontrol isolasi |
| `five-source` | [`../five-source.json`](../five-source.json) | 3 | Tiga pengulangan perluasan lima sumber | Bukti live |
| `load-series` | [`../load-series.json`](../load-series.json) | 600 | 100 permintaan per tingkat per mode | Bukti beban |

## Aturan penggunaan

- Tabel lama tiga mode memakai `full-conversation-v1`; angka asli adalah evaluator v1 dan koreksinya ada di [`../koreksi-evaluasi.md`](../koreksi-evaluasi.md).
- Tabel rute terkendali lama memakai `controlled-reference-json12` (12 rekaman per mode).
- `controlled-reference-ndjson6` dan `controlled-live-*` tidak boleh dijumlahkan dengan JSON 12 rekaman.
- `series-identity.json` di direktori induk memuat hasil verifikasi otomatis: jumlah, irisan `runId`, dan irisan `conversationId`.
- Checksum arsip ada di [`../../cleanup-2026-12-14/checksums.sha256`](../../cleanup-2026-12-14/checksums.sha256).
