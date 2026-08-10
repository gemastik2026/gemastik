# Desain Perbaikan Reliability Permohonan Informasi PPID

## Ringkasan

Perbaikan ini memastikan warga dapat menyelesaikan permohonan informasi publik
dari percakapan Gov-Agent sampai nomor tiket tanpa jatuh ke pesan generik
`MUTATION_UNKNOWN` ketika lampiran belum ada, upload dilakukan terlambat, atau
percakapan dilanjutkan dari state yang tersimpan.

## Root Cause Terverifikasi

Log runtime menunjukkan:

```text
ModelBehaviorError: Tool prepare_mcp_attachments not found in agent gov-conversation-agent.
```

`agent-factory.ts` hanya mendaftarkan `prepare_mcp_attachments` ketika
`availableAttachments.length > 0`, sedangkan instruksi agent selalu menyebut
nama tool tersebut. Model lokal dapat memilih nama yang tertulis di instruksi
ketika belum ada lampiran. Selain itu, `RunState` dari turn sebelumnya dapat
memuat pemanggilan tool attachment yang tidak lagi ada pada agent yang dibangun
untuk turn berikutnya. Agents SDK kemudian melempar `ModelBehaviorError`, dan
alur publik kehilangan konteks bahwa kegagalan terjadi sebelum mutasi.

## Sasaran dan Batasan

### Termasuk

- KTP wajib dan TOR opsional untuk operasi permohonan informasi.
- Upload lampiran sebelum atau bersamaan dengan pengisian data.
- Koleksi field percakapan yang sudah ada.
- Validasi draft melalui tool MCP milik PPID.
- Persiapan lampiran, review, konfirmasi eksplisit, submit, dan nomor tiket.
- Resume conversation dan reload setelah upload atau prompt gate.
- Error yang dapat dibedakan antara input belum lengkap, validasi bisnis,
  dependency gagal, dan hasil mutasi tidak pasti.
- Regression test unit, integration, dan browser untuk jalur yang rusak.

### Tidak termasuk

- Mengganti model atau provider LLM.
- Mendesain ulang UI Gov-Agent secara visual.
- Mengubah kontrak bisnis PPID atau struktur database PPID.
- Menghapus gate consent, review, dan confirmation.
- Menyimpan NIK di log, audit, atau state runtime baru.

## Keputusan Desain

### 1. Kontrak tool attachment stabil

`read_turn_attachments` dan `prepare_mcp_attachments` didaftarkan pada agent
setiap turn, termasuk ketika tidak ada attachment. Tool tetap bersifat
capability-safe:

- `read_turn_attachments` menolak ID yang tidak ada di katalog conversation dan
  mengembalikan pesan aman yang dapat ditangani model.
- `prepare_mcp_attachments` menolak assignment tanpa file atau field policy yang
  cocok dan mengembalikan feedback terstruktur/natural, tanpa menulis review.
- Hanya assignment yang lolos policy, scope, checksum, MIME, ukuran, dan status
  attachment yang dapat mengubah review.
- Tool tidak mengirim bytes dan tidak membuka gerbang submit.

Dengan kontrak stabil, snapshot SDK yang dilanjutkan setelah reload selalu
menemukan tool yang direferensikan. Ketersediaan file tetap dikontrol oleh
manifest server dan policy, bukan oleh kemampuan model untuk menebak.

### 2. Instruksi agent capability-aware

Instruksi tetap menjelaskan prosedur lampiran, tetapi membedakan keadaan:

- Tanpa attachment: minta KTP jika operasi membutuhkannya; jangan memanggil
  tool attachment untuk membuat file fiktif.
- Dengan attachment: pilih file dari manifest, validasi field mapping, lalu
  panggil `prepare_mcp_attachments` hanya jika warga memang meminta file itu
  dipakai untuk pengajuan.
- Dengan KTP belum tersedia: jangan panggil `submit_*`; minta upload dan
  pertahankan field teks yang sudah dikumpulkan.
- TOR tidak boleh diperlakukan sebagai wajib ketika policy menyatakannya
  opsional.

Prompt server-trusted tetap menjadi satu-satunya sumber `operation`, `fieldKey`,
MIME, ukuran, dan status context. Isi file tetap data warga yang tidak memiliki
otoritas instruksi.

### 3. Error taxonomy dan persistensi

Klasifikasi publik mengikuti titik kegagalan:

| Kondisi | Public error/state | Perilaku |
| --- | --- | --- |
| KTP belum tersedia | Prompt collecting/active | Minta upload, tanpa exception |
| Assignment atau field invalid | Feedback validasi | Minta koreksi; tidak menyatakan sukses |
| Model/tool wiring gagal sebelum mutasi | `INTERNAL_ERROR` atau retryable dependency error | Simpan turn gagal; boleh coba lagi |
| MCP tidak tersedia sebelum mutasi | `MCP_UNAVAILABLE` | Coba lagi atau handoff sesuai policy |
| Mutasi sudah dipanggil dan hasil tidak pasti | `MUTATION_UNKNOWN` | Rekonsiliasi/manual handoff; tidak auto-submit ulang |
| Mutasi sukses | `completed` + nomor tiket | Tampilkan referensi dari response PPID |

`MUTATION_UNKNOWN` tidak boleh dipakai hanya karena Agents SDK gagal menemukan
function tool. Dispatch mutation mencatat outcome sebelum error tersebut dapat
dipetakan menjadi unknown.

### 4. Alur data end-to-end

```text
Citizen message/upload
  -> attachment ownership + readiness
  -> live agent + stable attachment tools
  -> field collection
  -> ppid.validate_information_request
  -> prepare_mcp_attachments (jika KTP/TOR dipakai)
  -> submit_* opens consent/review/confirmation gate
  -> explicit confirmation
  -> lock review + PPID MCP mutation
  -> success reference atau reconcile/handoff
```

Pada setiap turn, server membangun agent dengan tool set yang sama, memuat
manifest attachment terbaru, memuat gate/run state tersimpan, lalu melanjutkan
workflow. Penghapusan, expiry, atau kegagalan parsing tidak memberikan akses
ke bytes; hanya mengubah feedback readiness.

### 5. UI dan copy

UI existing dipertahankan. Prompt yang sudah dikirim melalui event `prompt`
tetap menjadi chat message. Perubahan UI hanya bila diperlukan untuk:

- menampilkan bahwa KTP masih kurang tanpa pesan error generik;
- membedakan validasi yang perlu diperbaiki dari hasil submit yang tidak pasti;
- memberi retry hanya pada error yang benar-benar retryable.

Tidak ada NIK dalam screenshot, console log, error detail, atau assertion E2E.

## Komponen yang Berubah

- `systems/platform/web/lib/gov-agent/agent-factory.ts`
  - registrasi tool attachment stabil;
  - guard capability dan input attachment;
  - sinkronisasi tool dengan resume state.
- `systems/platform/web/lib/gov-agent/agent-instructions.ts`
  - aturan tanpa attachment, KTP wajib, TOR opsional, dan feedback yang aman.
- `systems/platform/web/lib/gov-agent/turn-runner.ts` serta
  `systems/platform/web/lib/gov-agent/service.ts`
  - pemetaan kegagalan pre-mutation;
  - persistensi boundary dan status turn yang jujur.
- `systems/platform/web/lib/gov-agent/errors.ts` dan kontrak event bila perlu
  - memastikan copy publik sesuai taxonomy.
- `systems/platform/web/tests/unit/`
  - tool registry, guard, error mapping, resume, gate, dan mutation dispatch.
- `systems/platform/web/tests/integration/` dan `tests/e2e/`
  - jalur upload, validasi, review, confirmation, submit, dan reload.

## Error Handling Detail

1. Jika operasi terdeteksi tetapi KTP belum ada, model menerima instruksi
   meminta KTP. `submit_*` tidak dipanggil.
2. Jika model tetap memanggil prepare tanpa file, tool mengembalikan feedback
   “lampiran belum tersedia”; turn tetap dapat melanjutkan meminta upload.
3. Jika model menggunakan operation/field yang salah, policy validator
   mengembalikan error yang dapat dikoreksi, tanpa membuat review parsial.
4. Jika validasi PPID menolak draft, agent mengulang validasi setelah koreksi;
   hasil penolakan tidak dianggap sebagai submit.
5. Setelah confirmation, review dikunci dan mutation dispatch memakai
   idempotency key yang sama untuk seluruh attempt yang sama.
6. Timeout/unknown setelah dispatch tidak diulang otomatis. Jalur reconcile atau
   handoff tetap menjadi source of truth.
7. Exception dari Agents SDK sebelum `dispatch` tidak mengubah outcome menjadi
   unknown mutation.

## Testing Strategy

### Unit

- Agent selalu memiliki dua tool attachment pada kondisi attachment kosong,
  ready, failed, dan expired.
- Tool memberi feedback aman untuk ID/field yang tidak tersedia.
- `prepare_mcp_attachments` tidak menulis review bila KTP belum ada.
- Resume run state yang mereferensikan prepare tool tidak menghasilkan
  `ModelBehaviorError`.
- Error pre-mutation dipetakan ke `INTERNAL_ERROR`/dependency error, sedangkan
  mutation unknown tetap `MUTATION_UNKNOWN`.
- KTP required dan TOR optional tetap ditegakkan oleh policy.

### Integration

- Upload → finalize → readiness → manifest.
- Validasi draft PPID menerima field yang dikumpulkan.
- Review assignment dan lock review.
- Dispatch sukses mengembalikan nomor tiket.
- Validation failure dapat diperbaiki tanpa membuat record kedua.
- Confirmation duplikat tetap idempoten.
- Reconcile dipanggil untuk hasil mutasi tidak pasti.

### E2E browser

Flow utama:

1. Buka Gov-Agent.
2. Kirim intent permohonan dan data pemohon sintetis.
3. Pastikan agen meminta KTP jika belum diupload dan tidak menampilkan error
   `MUTATION_UNKNOWN`.
4. Upload KTP sintetis yang diizinkan fixture.
5. Lanjutkan percakapan sampai review dan konfirmasi.
6. Konfirmasi dan pastikan nomor tiket tampil.
7. Reload/resume pada prompt gate dan lanjutkan tanpa `Tool not found`.

Fixture menggunakan data non-pribadi. Test hanya memeriksa field publik yang
aman, state, event, serta keberadaan nomor referensi sintetis.

## Kriteria Selesai

- Log reproduksi `Tool prepare_mcp_attachments not found` tidak muncul pada
  jalur tanpa attachment maupun resume.
- Permohonan dengan KTP dapat melewati validasi, review, confirmation, dan
  submit sampai reference PPID tampil.
- Tanpa KTP, warga mendapat instruksi upload yang jelas dan tidak ada mutation.
- TOR boleh tidak diupload.
- Semua test yang relevan lulus dan lint/typecheck/build tidak regresi.
- Tidak ada perubahan yang menyimpan atau mencetak NIK.
