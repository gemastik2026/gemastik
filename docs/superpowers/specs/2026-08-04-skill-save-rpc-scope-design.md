# Perbaikan Penyimpanan Skill pada RPC Scoped

## Status

Disetujui untuk implementasi berdasarkan reproduksi browser dan persetujuan pengguna untuk melanjutkan.

## Masalah

Editor Skill manual berhasil memvalidasi dan mengirim Server Action, tetapi perubahan tidak tersimpan. Reproduksi lokal dengan akun administrator menunjukkan pesan `Skill tidak dapat disimpan. Input lokal tetap tersedia.`

`createSkillRevisionService.commit()` masih memanggil `SkillRepository.commitRevision()`. Adapter tersebut adalah jalur lama: ia mengirim `p_owner_scope: "institution"` secara hard-coded dan tidak mengirim `p_institution_id`. Database saat ini menggunakan RPC scoped `commit_skill_revision` yang memerlukan pasangan scope dan institution ID. Repository sudah memiliki adapter scoped yang benar melalui `commitSkillRevision(ctx, input)`, tetapi service editor belum menggunakannya.

## Tujuan dan batasan

- Save dari editor manual bekerja untuk scope platform dan institution.
- Tetap mempertahankan validasi paket, upload object immutable, deduplikasi checksum, optimistic locking, cleanup object saat gagal, dan failure audit.
- Conflict tetap dikembalikan sebagai status `conflict`; error lain tetap dikembalikan sebagai `unavailable` tanpa membocorkan detail database ke UI.
- Tidak mengubah skema database atau membuat RPC baru.
- Tidak menyimpan kredensial pengujian di source code, test fixture, atau dokumentasi.

## Desain

Service revision mempertahankan pipeline persiapan file yang ada sampai `replaceUploadFiles()`. Pada titik commit metadata, service membangun context berikut:

```ts
const context = {
  actorId: input.actorId,
  scope: input.scope,
  agentId: input.agentId,
};
```

Service kemudian memanggil `repository.commitSkillRevision(context, input)` dengan `skillId`, package/revision/upload IDs, expected lock version, source, checksum, validation, model, dan projection. Adapter repository scoped bertanggung jawab mengirim `p_owner_scope` dan `p_institution_id` sesuai `ResourceScope`, serta tetap memiliki fallback kontrak legacy yang sudah ada bila schema endpoint lama terdeteksi.

Alur hasil:

```text
UI editor
  -> saveSkillStudioAction
  -> createSkillRevisionService.commit
  -> upload + manifest
  -> commitSkillRevision(scoped context)
  -> Supabase commit_skill_revision
  -> success / conflict / unavailable
```

Jika commit berhasil, manifest staging dibersihkan oleh adapter dan action mengembalikan receipt. Jika gagal non-conflict, service menghapus object yang baru di-upload dan menulis audit failure seperti sebelumnya. Jika lock stale, service tidak menghapus object agar retry/conflict recovery tetap konsisten.

## Test strategy

1. Unit service regression test memastikan `commit()` memanggil `commitSkillRevision` dengan `actorId`, `scope`, dan `agentId`, serta tidak memanggil adapter lama.
2. Unit repository contract test memastikan adapter scoped mengirim `p_owner_scope` dan `p_institution_id` untuk institution maupun platform.
3. Regression test tetap mencakup cleanup object dan failure audit.
4. Browser E2E menggunakan akun administrator yang disediakan pengguna untuk mengubah `SKILL.md`, menyimpan, memuat ulang halaman, dan memastikan isi perubahan tetap ada.

## Keputusan yang tidak diambil

- Tidak merutekan editor ke `createSkillLifecycleService`, karena itu memperluas perubahan API dan menduplikasi jalur editor yang sudah stabil.
- Tidak memperbaiki adapter lama dengan menambah parameter scope, karena adapter scoped yang canonical sudah tersedia dan dipakai oleh lifecycle service.
