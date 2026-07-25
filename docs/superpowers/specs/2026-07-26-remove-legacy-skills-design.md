# Design: Hapus Skills Legacy

**Date**: 2026-07-26  
**Status**: Approved

## Tujuan

Menghapus konsep "Skill legacy" (skill dengan `packageRevisionId = null`) dari sistem. Semua skill wajib melalui Skill Studio dan memiliki package revision. Jalur pembuatan skill inline di agent editor ditutup.

## Definisi

| Istilah | Deskripsi |
|---|---|
| Skill legacy | Skill yang dibuat inline di agent editor, `packageRevisionId = null`, tidak punya package/revision di storage |
| Skill packaged | Skill yang dibuat/committed lewat Skill Studio, punya `packageRevisionId` valid, files di `skill-packages` bucket |

## Perubahan

### 1. Database Migration

Script migrasi SQL baru di `supabase/migrations/` yang:

1. **Generate package dari data legacy** — Untuk setiap skill dengan `package_revision_id IS NULL`:
   - Generate `SKILL.md` dari `name` (judul), `description` (frontmatter deskripsi), `instructions` (body markdown)
   - Insert row ke `skill_packages`
   - Insert row ke `skill_package_revisions` (v1, checksum dari SKILL.md)
   - Insert row ke `skill_package_files` (SKILL.md content)
   - Update `skills.package_id`, `skills.package_revision_id`, `skills.package_root_checksum`

2. **Validasi** — Assert tidak ada skill dengan `package_revision_id IS NULL` tersisa

3. **Enforce constraint** — `ALTER TABLE skills ALTER COLUMN package_revision_id SET NOT NULL`

### 2. UI Changes

**a. Hapus badge "Skill legacy"**
- File: `systems/platform/web/components/agents/skills-section.tsx`
- Hapus conditional badge; semua skill tampil sebagai "Paket tersimpan"

**b. Tutup inline creation**
- File: `systems/platform/web/components/agents/skills-section.tsx`
- Tombol "Tambah Skill" langsung navigasi ke `/skills/new` (Skill Studio)
- Tidak ada lagi form inline

**c. Halaman new skill**
- File: `systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/[agentId]/skills/new/page.tsx`
- Pastikan flow langsung ke Skill Studio, hasilkan packaged skill

### 3. Code Cleanup

**Types & Schema:**
- `lib/agents/types.ts`: `packageRevisionId` → required (`string`, bukan `string | null`)
- `lib/agents/schema.ts`: `packageRevisionId` → required (hapus `.nullable()`)
- `lib/skills/types.ts`: `packageRevisionId` → required
- `lib/skills/editor-state.ts`: `createNewSkillEditorState()` langsung assign `packageRevisionId` dari package Skill Studio

**Service Layer:**
- `lib/skills/service.ts`: Hapus branch `load()` yang sintesis SKILL.md dari proyeksi (line ~316-329). `load()` selalu return dari revision.
- `lib/agents/service.ts`: `createInitialAgentDraft()` — skill dibuat lewat Skill Studio
- `lib/agents/draft-operations.ts`: `createSkill()` — langsung set `packageRevisionId` dari commit

**Repository:**
- `lib/skills/repository.ts`: Sederhanakan `loadStudio()` — selalu fetch revision & files, hapus branch `if (!pkgRevision)`

**Version Snapshot:**
- `lib/agents/version-schema.ts`: Hapus normalisasi `packageRevisionId: null` untuk V1-V3; upgrade assign nilai dari migrasi

**Bootstrap:**
- `scripts/bootstrap-ppid-mvp.ts`: Set `packageRevisionId` ke UUID valid, bukan `null`

### 4. Tests

- Update `tests/components/agent-editor.test.tsx` — hapus test "shows skill legacy badge"
- Update `tests/e2e/agent-skill-studio.spec.ts` — hapus test "opens legacy skill editor"
- Update unit tests yang reference `packageRevisionId: null`
- Tambah test untuk tombol "Tambah Skill" → navigasi ke Skill Studio

## Yang Tidak Berubah

- Skill Studio (commit, load, duplicate) — tetap sama
- Publication service — tetap mapping `packageRevisionId` dari DB
- Evaluation sessions — tidak terpengaruh
- API endpoints — tidak berubah
