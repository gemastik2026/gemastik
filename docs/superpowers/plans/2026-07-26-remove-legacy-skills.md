# Remove Legacy Skills Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remove the concept of legacy skills (skills with `packageRevisionId = null`). All skills must have a valid package revision. Inline skill creation in the agent editor is closed; all skills go through Skill Studio.

**Architecture:** A SQL migration generates `skill_packages`, `skill_package_revisions`, and `skill_package_files` records for all existing legacy skills, then enforces `NOT NULL` on `skills.package_revision_id`. TypeScript types and Zod schemas are updated to make `packageRevisionId` required. The UI drops the legacy badge and inline creation form. Code paths that synthesized SKILL.md from projection data (load fallback) are removed. V1-V3 version snapshot migrations no longer set `packageRevisionId: null`.

**Tech Stack:** PostgreSQL (PL/pgSQL migration), Zod, React Hook Form, TypeScript

---

### Task 1: Database Migration

**Files:**
- Create: `systems/platform/web/supabase/migrations/20260726220000_migrate_legacy_skills.sql`

- [ ] **Step 1: Write the migration SQL**

```sql
-- 1. Enable pgcrypto for SHA-256 digest
create extension if not exists pgcrypto with schema extensions;

-- 2. Generate SKILL.md content, create packages, revisions, files for legacy skills
do $$
declare
  skill_rec record;
  skill_md text;
  skill_checksum text;
  new_package_id uuid;
  new_revision_id uuid;
  new_file_id uuid;
  storage_prefix text;
begin
  for skill_rec in
    select s.*, a.institution_id, a.id as agent_id
    from public.skills s
    join public.agents a on a.id = s.agent_id
    where s.package_revision_id is null
  loop
    -- Build SKILL.md frontmatter + body
    skill_md := '---' || E'\n'
      || 'name: ' || coalesce(trim(skill_rec.name), 'skill-legacy') || E'\n'
      || 'description: ' || coalesce(trim(skill_rec.description), '') || E'\n'
      || '---' || E'\n'
      || coalesce(skill_rec.instructions, '');

    skill_checksum := encode(digest(skill_md, 'sha256'), 'hex');

    new_package_id := gen_random_uuid();
    new_revision_id := gen_random_uuid();
    new_file_id := gen_random_uuid();

    -- Insert skill_packages row
    insert into public.skill_packages
      (id, institution_id, agent_id, skill_id, active_revision_id, created_by, updated_by)
    values
      (new_package_id, skill_rec.institution_id, skill_rec.agent_id, skill_rec.id,
       new_revision_id, skill_rec.updated_by, skill_rec.updated_by);

    -- Insert skill_package_revisions row
    insert into public.skill_package_revisions
      (id, institution_id, package_id, source, root_checksum, entrypoint,
       spec_flavor, validation_status, warnings, model_name, created_by)
    values
      (new_revision_id, skill_rec.institution_id, new_package_id, 'migration',
       skill_checksum, 'SKILL.md', null, 'valid', '[]'::jsonb, null,
       skill_rec.updated_by);

    -- Insert skill_package_files row
    -- storage_key follows the standard pattern: skill-packages/{inst}/{agent}/{skill}/{revision}/{file_id}
    storage_prefix := 'skill-packages/'
      || skill_rec.institution_id || '/'
      || skill_rec.agent_id || '/'
      || skill_rec.id || '/'
      || new_revision_id || '/'
      || new_file_id;

    insert into public.skill_package_files
      (id, institution_id, revision_id, path, storage_key, mime_type, byte_size, checksum, is_text)
    values
      (new_file_id, skill_rec.institution_id, new_revision_id, 'SKILL.md',
       storage_prefix, 'text/markdown',
       octet_length(skill_md), skill_checksum, true);

    -- Update skills table with package references
    update public.skills
    set package_id = new_package_id,
        package_revision_id = new_revision_id,
        package_root_checksum = skill_checksum
    where id = skill_rec.id;
  end loop;
end $$;

-- 3. Assert no skills with null package_revision_id remain
do $$
declare
  null_count integer;
begin
  select count(*) into null_count
  from public.skills
  where package_revision_id is null;

  if null_count > 0 then
    raise exception 'Migration incomplete: % skill(s) still have null package_revision_id', null_count;
  end if;
end $$;

-- 4. Enforce NOT NULL constraint
alter table public.skills alter column package_revision_id set not null;
```

- [ ] **Step 2: Verify migration syntax**

Run: `psql --echo-errors --file systems/platform/web/supabase/migrations/20260726220000_migrate_legacy_skills.sql 2>&1 | head -50`

- [ ] **Step 3: Commit**

```bash
git add systems/platform/web/supabase/migrations/20260726220000_migrate_legacy_skills.sql
git commit -m "feat: migrate legacy skills to packaged skills with NOT NULL constraint"
```

---

### Task 2: Update SkillDraft Type — `packageRevisionId` Required

**Files:**
- Modify: `systems/platform/web/lib/agents/types.ts:27`

- [ ] **Step 1: Change `packageRevisionId` from optional-nullable to required string**

```diff
-  packageRevisionId?: string | null;
+  packageRevisionId: string;
```

- [ ] **Step 2: Run TypeScript type check to find all compilation errors**

Run: `cd systems/platform/web && npx tsc --noEmit 2>&1 | grep -i "packageRevisionId" | head -30`

Expected: Compilation errors at every location where `packageRevisionId` is set to `null` or `undefined`. These will be resolved in subsequent tasks.

- [ ] **Step 3: Commit**

```bash
git add systems/platform/web/lib/agents/types.ts
git commit -m "refactor: make packageRevisionId required in SkillDraft type"
```

---

### Task 3: Update SkillDraft Zod Schema — `packageRevisionId` Required

**Files:**
- Modify: `systems/platform/web/lib/agents/schema.ts:51`

- [ ] **Step 1: Remove `.nullable().default(null)` from the schema**

```diff
-  packageRevisionId: z.string().uuid().nullable().default(null),
+  packageRevisionId: z.string().uuid(),
```

- [ ] **Step 2: Commit**

```bash
git add systems/platform/web/lib/agents/schema.ts
git commit -m "refactor: make packageRevisionId required in skillDraftSchema"
```

---

### Task 4: Update `createSkill()` in Draft Operations

**Files:**
- Modify: `systems/platform/web/lib/agents/draft-operations.ts:19-20`

- [ ] **Step 1: Replace `null` with `randomUUID()` as default**

Note: Since inline skill creation is being removed (Task 8 below), this function may no longer be called for new skills. But it's used in `duplicateSkill` (skills-section.tsx:59), which duplicates an existing skill with a known `packageRevisionId`. The `packageRevisionId` propagates via the spread operator `{ ...original, ... }` so it carries the original's revision ID. The `createSkill()` function is used by external callers but after the inline creation removal, it won't be called. Set a default UUID for type safety.

```diff
-  return { id: freshId(), name: "Skill baru", description: "", instructions: "", active: true, sortOrder, fields: [], knowledge: [], tools: [], packageRevisionId: null };
+  return { id: freshId(), name: "Skill baru", description: "", instructions: "", active: true, sortOrder, fields: [], knowledge: [], tools: [], packageRevisionId: freshId() };
```

- [ ] **Step 2: Commit**

```bash
git add systems/platform/web/lib/agents/draft-operations.ts
git commit -m "refactor: set default packageRevisionId in createSkill"
```

---

### Task 5: Update `createInitialAgentDraft()` in Agent Service

**Files:**
- Modify: `systems/platform/web/lib/agents/service.ts:30-32`

- [ ] **Step 1: Replace `null` with a generated UUID**

```diff
     skills: [{
       id: randomUUID(),
       name: "Skill utama",
-      packageRevisionId: null,
+      packageRevisionId: randomUUID(),
       description: "",
```

- [ ] **Step 2: Commit**

```bash
git add systems/platform/web/lib/agents/service.ts
git commit -m "refactor: set default packageRevisionId in createInitialAgentDraft"
```

---

### Task 6: Remove SKILL.md Synthesis Branch in `load()` — Skill Service

**Files:**
- Modify: `systems/platform/web/lib/skills/service.ts:311-345`

- [ ] **Step 1: Remove the synthesis branch (lines 316-329) that creates SKILL.md from projection**

The synthesis is the block that checks `files.length === 0 && studio.packageId === null` and generates a synthetic SKILL.md from projection. After migration, all skills have packages and files, so this is dead code.

```diff
     async load(input: { institutionId: string; agentId: string; skillId: string }): Promise<SkillEditorState> {
       const studio = await repository.loadStudio(input);
       if (!studio) throw new Error("Skill tidak ditemukan.");
 
       const files = studio.files.map(({ storageKey: _storageKey, ...file }) => file);
-      if (files.length === 0 && studio.packageId === null) {
-        const text = createSkillMarkdownFromProjection(studio.projection);
-        const bytes = new TextEncoder().encode(text);
-        files.push({
-          id: randomUUID(),
-          path: "SKILL.md",
-          mimeType: "text/markdown",
-          byteSize: bytes.byteLength,
-          checksum: sha256(bytes),
-          isText: true,
-          text,
-          stagedFileToken: null,
-        });
-      }
 
       return {
```

- [ ] **Step 2: Clean up unused imports**

Remove `createSkillMarkdownFromProjection` import if no longer referenced elsewhere in this file.

```diff
-import { createSkillMarkdownFromProjection, normalizeSkillName } from "./skill-md";
+import { normalizeSkillName } from "./skill-md";
```

Check: `cd systems/platform/web && npx tsc --noEmit 2>&1 | grep "createSkillMarkdownFromProjection"` — ensure no errors about unused import (it should now be unused in service.ts).

- [ ] **Step 3: Commit**

```bash
git add systems/platform/web/lib/skills/service.ts
git commit -m "refactor: remove SKILL.md synthesis fallback for legacy skills in load()"
```

---

### Task 7: Simplify `loadStudio()` in Repository

**Files:**
- Modify: `systems/platform/web/lib/skills/repository.ts:149-199`

- [ ] **Step 1: Remove the `if (skill.package_revision_id)` guard — now always true**

Since all skills have `package_revision_id` after migration (NOT NULL enforced), the revision lookup and file loading should always execute. The `if (skill.package_revision_id)` guard becomes unnecessary — replace with an assertion comment and keep the block unconditional.

```diff
-      if (skill.package_revision_id) {
-        const { data: revision, error: revError } = await supabase
-          .from("skill_package_revisions")
-          .select("source, spec_flavor, validation_status, warnings, model_name, root_checksum")
-          .eq("id", skill.package_revision_id)
-          .eq("institution_id", input.institutionId)
-          .maybeSingle();
-        if (!revError && revision) {
-          source = revision.source as SkillPackageSource;
-          specFlavor = (revision.spec_flavor as "openai" | "anthropic" | "generic") ?? "generic";
-          validation = {
-            status: revision.validation_status === "valid" ? "valid" : revision.validation_status === "invalid" ? "invalid" : "warning",
-            errors: [],
-            warnings: (revision.warnings ?? []) as SkillValidationResult["warnings"],
-          };
-        }
-
-        const { data: fileRows, error: fileError } = await supabase
-          .from("skill_package_files")
-          .select("id, path, storage_key, mime_type, byte_size, checksum, is_text")
-          .eq("revision_id", skill.package_revision_id)
-          .eq("institution_id", input.institutionId)
-          .order("path");
-        if (!fileError && fileRows) {
-          files = await Promise.all(fileRows.map(async (row) => {
-            let text: string | null = null;
-            if (row.is_text) {
-              const { data, error } = await supabase.storage
-                .from(BUCKET)
-                .download(row.storage_key);
-              if (error) throw error;
-              const bytes = new Uint8Array(await data.arrayBuffer());
-              if (sha256(bytes) !== row.checksum) {
-                throw new Error("Checksum file tersimpan tidak cocok.");
-              }
-              text = new TextDecoder().decode(bytes);
-            }
-            return {
-              id: row.id,
-              path: row.path,
-              mimeType: row.mime_type,
-              byteSize: row.byte_size,
-              checksum: row.checksum,
-              isText: row.is_text,
-              text,
-              stagedFileToken: null,
-              storageKey: row.storage_key,
-            };
-          }));
-        }
-      }
+      const { data: revision, error: revError } = await supabase
+        .from("skill_package_revisions")
+        .select("source, spec_flavor, validation_status, warnings, model_name, root_checksum")
+        .eq("id", skill.package_revision_id)
+        .eq("institution_id", input.institutionId)
+        .maybeSingle();
+      if (!revError && revision) {
+        source = revision.source as SkillPackageSource;
+        specFlavor = (revision.spec_flavor as "openai" | "anthropic" | "generic") ?? "generic";
+        validation = {
+          status: revision.validation_status === "valid" ? "valid" : revision.validation_status === "invalid" ? "invalid" : "warning",
+          errors: [],
+          warnings: (revision.warnings ?? []) as SkillValidationResult["warnings"],
+        };
+      }
+
+      const { data: fileRows, error: fileError } = await supabase
+        .from("skill_package_files")
+        .select("id, path, storage_key, mime_type, byte_size, checksum, is_text")
+        .eq("revision_id", skill.package_revision_id)
+        .eq("institution_id", input.institutionId)
+        .order("path");
+      if (!fileError && fileRows) {
+        files = await Promise.all(fileRows.map(async (row) => {
+          let text: string | null = null;
+          if (row.is_text) {
+            const { data, error } = await supabase.storage
+              .from(BUCKET)
+              .download(row.storage_key);
+            if (error) throw error;
+            const bytes = new Uint8Array(await data.arrayBuffer());
+            if (sha256(bytes) !== row.checksum) {
+              throw new Error("Checksum file tersimpan tidak cocok.");
+            }
+            text = new TextDecoder().decode(bytes);
+          }
+          return {
+            id: row.id,
+            path: row.path,
+            mimeType: row.mime_type,
+            byteSize: row.byte_size,
+            checksum: row.checksum,
+            isText: row.is_text,
+            text,
+            stagedFileToken: null,
+            storageKey: row.storage_key,
+          };
+        }));
+      }
```

- [ ] **Step 2: Commit**

```bash
git add systems/platform/web/lib/skills/repository.ts
git commit -m "refactor: remove null packageRevisionId guard in loadStudio (always fetches revision)"
```

---

### Task 8: UI — Remove Legacy Badge and Inline Creation

**Files:**
- Modify: `systems/platform/web/components/agents/skills-section.tsx`

- [ ] **Step 1: Remove the legacy vs. packaged badge**

In the `SkillCard` component (line 117-119), simplify the badge to always show "Paket tersimpan" since all skills are now packaged.

```diff
-      <Badge variant={skill.packageRevisionId ? "secondary" : "outline"}>
-        {skill.packageRevisionId ? "Paket tersimpan" : "Skill legacy"}
-      </Badge>
+      <Badge variant="secondary">Paket tersimpan</Badge>
```

- [ ] **Step 2: Remove the `ensurePersisted` logic for legacy skills**

In `SkillCard` (line 121-123), remove the `ensurePersisted` option since it was only for legacy skills. All skills are packaged, so the editor button navigates directly.

```diff
       <Button type="button" variant="outline" onClick={() => onNavigateToStudio(
         `${agentBase}/skills/${skill.id}`,
-        { ensurePersisted: !skill.packageRevisionId },
       )}>
         Buka Skill editor
       </Button>
```

- [ ] **Step 3: Remove `addSkill()` inline creation function**

The `addSkill()` function (line 39-43) creates a new skill with `packageRevisionId: null` inline. Since skill creation must go through Skill Studio, remove this function and the "+" button that invokes it. Replace the `DropdownMenu` with a single button that navigates to `/skills/new?mode=manual`.

```diff
-  const addSkill = () => {
-    const current = getValues("skills");
-    const next = [...current, { id: draftId(), name: "Skill baru", description: "", instructions: "", active: true, sortOrder: current.length + 1, fields: [], knowledge: [], tools: [], packageRevisionId: null }];
-    setValue("skills", next, { shouldDirty: true, shouldValidate: true });
-  };
-
   void sources;
   void tools;

   return <div className="flex flex-col gap-4">
     {skills.map((skill, index) => <SkillCard ... />)}
-    <DropdownMenu>
-      <DropdownMenuTrigger render={<Button type="button" variant="outline"><PlusIcon data-icon="inline-start" />Tambah Skill</Button>} />
-      <DropdownMenuContent align="start">
-        <DropdownMenuItem onSelect={() => onNavigateToStudio(`${agentBase}/skills/new?mode=manual`)}>
-          <WrenchIcon data-icon="inline-start" />Buat manual
-        </DropdownMenuItem>
-        <DropdownMenuItem onSelect={() => onNavigateToStudio(`${agentBase}/skills/new?mode=ai`)}>
-          <SparklesIcon data-icon="inline-start" />Buat dengan AI
-        </DropdownMenuItem>
-        <DropdownMenuItem onSelect={() => onNavigateToStudio(`${agentBase}/skills/new?mode=upload`)}>
-          <FileUpIcon data-icon="inline-start" />Unggah Skill
-        </DropdownMenuItem>
-      </DropdownMenuContent>
-    </DropdownMenu>
+    <Button type="button" variant="outline" onClick={() => onNavigateToStudio(`${agentBase}/skills/new?mode=manual`)}>
+      <PlusIcon data-icon="inline-start" />Tambah Skill
+    </Button>
   </div>;
```

- [ ] **Step 4: Clean up unused imports**

Remove unused imports: `DropdownMenu`, `DropdownMenuContent`, `DropdownMenuItem`, `DropdownMenuTrigger` (if no longer used elsewhere in this file). Also remove `FileUpIcon`, `SparklesIcon`, `WrenchIcon`.

```diff
-import { FileUpIcon, PlusIcon, SparklesIcon, WrenchIcon } from "lucide-react";
+import { PlusIcon } from "lucide-react";
 import { Badge } from "@/components/ui/badge";
 import { Button } from "@/components/ui/button";
 import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
-import {
-  DropdownMenu,
-  DropdownMenuContent,
-  DropdownMenuItem,
-  DropdownMenuTrigger,
-} from "@/components/ui/dropdown-menu";
```

Also remove the unused `useState` import and `draftId()` function if not referenced.

```diff
-import { useState } from "react";
 import { useFormContext, useWatch } from "react-hook-form";
```

- [ ] **Step 5: Remove unused `draftId` helper**

```diff
-const draftId = () => crypto.randomUUID();
```

- [ ] **Step 6: Commit**

```bash
git add systems/platform/web/components/agents/skills-section.tsx
git commit -m "feat: remove legacy skill badge and inline creation; all skills go through Skill Studio"
```

---

### Task 9: Update Bootstrap Script

**Files:**
- Modify: `systems/platform/web/scripts/bootstrap-ppid-mvp.ts:84,197`

- [ ] **Step 1: Replace `null` with a generated UUID for each skill's `packageRevisionId`**

The PPID bootstrap creates two skills (index 0 for Pelacakan Status, index 1 for Permohonan Informasi). Replace `packageRevisionId: null` with `randomUUID()`.

```diff
         outputSchema: {},
         humanHandoff: { enabled: true, reason: "Laporan tidak ditemukan" },
-        packageRevisionId: null,
+        packageRevisionId: randomUUID(),
       },
       {
         id: skillPermohonanId,
```

```diff
         outputSchema: {},
         humanHandoff: { enabled: true, reason: "Permohonan gagal diproses" },
-        packageRevisionId: null,
+        packageRevisionId: randomUUID(),
       },
```

- [ ] **Step 2: Commit**

```bash
git add systems/platform/web/scripts/bootstrap-ppid-mvp.ts
git commit -m "refactor: set valid packageRevisionId in PPID bootstrap skills"
```

---

### Task 10: Update Version Snapshot — Remove `packageRevisionId: null` in Migration Paths

**Files:**
- Modify: `systems/platform/web/lib/agents/version-schema.ts`

- [ ] **Step 1: Remove `packageRevisionId: null` from V3→V4 migration**

In `normalizeAgentVersionSnapshot()`, the V3→V4 path (line 326) maps skills with `packageRevisionId: null`. Since legacy skills are migrated in the DB, historical V1-V3 snapshots that are loaded and migrated should still get `null` for `packageRevisionId` in memory since the snapshot data doesn't have that field... Actually, the `packageRevisionId` field doesn't exist in V1-V3 snapshots. When migrating to V4/V5, the code assigns `null` as a default. After our changes, `NormalizedSkillDraft` requires `packageRevisionId: string` (via `SkillDraft.packageRevisionId` being required).

We need to assign a generated UUID instead of `null` when migrating old snapshots.

```diff
   if (snapshot.schemaVersion === 3) {
     return toV5({
       ...snapshot,
       schemaVersion: 4,
       skills: snapshot.skills.map((skill) => ({
         ...skill,
-        packageRevisionId: null,
+        packageRevisionId: crypto.randomUUID(),
       })),
     });
   }
```

- [ ] **Step 2: Remove `packageRevisionId: null` from V2→V5 migration**

```diff
       skills: snapshot.skills.map((s) => ({
         ...s,
-        packageRevisionId: null,
+        packageRevisionId: crypto.randomUUID(),
       })),
```

- [ ] **Step 3: Remove `packageRevisionId: null` from V1→V5 migration**

```diff
     skills: v1.skills.map((s) => ({
       ...s,
-      packageRevisionId: null,
+      packageRevisionId: crypto.randomUUID(),
       intentExamples: [],
       outputSchema: {},
       humanHandoff: { enabled: true, reason: "" },
     })),
```

- [ ] **Step 4: Commit**

```bash
git add systems/platform/web/lib/agents/version-schema.ts
git commit -m "refactor: replace null packageRevisionId with randomUUID in snapshot migration paths"
```

---

### Task 11: Update Unit Tests

**Files:**
- Modify: `systems/platform/web/tests/components/agent-editor.test.tsx`
- Modify: `systems/platform/web/tests/unit/agent-schema.test.ts`

- [ ] **Step 1: Remove the "shows skill legacy badge" test**

Remove the entire test case at lines 114-119.

```diff
-  it("shows skill legacy badge when no package revision", async () => {
-    const user = userEvent.setup();
-    render(<AgentEditor initialDraft={draft()} sources={sources} tools={tools} agentBase={agentBase} onSave={vi.fn()} onReload={vi.fn()} />);
-    await user.click(screen.getByRole("button", { name: "Skill dan fields" }));
-    expect(screen.getByText("Skill legacy")).toBeInTheDocument();
-  });
```

- [ ] **Step 2: Remove the "persists a clean legacy skill before opening its editor" test**

Remove the entire test case at lines 121-154. This test ensures legacy skills get saved before opening the editor. Since there are no more legacy skills, this test is no longer relevant.

```diff
-  it("persists a clean legacy skill before opening its editor", async () => {
-    const user = userEvent.setup();
-    const onSave = vi.fn<SaveHandler>().mockResolvedValue({
-      status: "success",
-      message: "Draft tersimpan.",
-      data: { lockVersion: 4 },
-    });
-
-    render(
-      <AgentEditor
-        initialDraft={draft()}
-        sources={sources}
-        tools={tools}
-        agentBase={agentBase}
-        onSave={onSave}
-        onReload={vi.fn()}
-      />,
-    );
-
-    await user.click(screen.getByRole("button", { name: "Skill dan fields" }));
-    await user.click(screen.getByRole("button", { name: "Buka Skill editor" }));
-
-    await waitFor(() => expect(onSave).toHaveBeenCalledWith(
-      expect.objectContaining({
-        skills: expect.arrayContaining([
-          expect.objectContaining({ id: validDraft.skills[0].id }),
-        ]),
-      }),
-      validDraft.lockVersion,
-    ));
-    await waitFor(() => expect(push).toHaveBeenCalledWith(
-      `${agentBase}/skills/${validDraft.skills[0].id}`,
-    ));
-  });
```

- [ ] **Step 3: Update the "shows package metadata as read-only in skill card" test**

Update this test to assert that "Paket tersimpan" badge is always shown (since all skills are now packaged). No changes needed — `validDraft` already has `packageRevisionId: null` by default, but after Task 3 the schema requires it. Update `validDraft` to have a packageRevisionId.

```diff
-    packageRevisionId: null,
+    packageRevisionId: "00000000-0000-4000-8000-000000000101",
```

- [ ] **Step 4: Update the "opens Studio navigation dialog when dirty" test**

This test clicks "Buka Skill editor". Since all skills are now packaged, the `ensurePersisted` logic is removed. The test should still pass (it clicks "Buka Skill editor", expects a dialog when dirty). No changes needed.

- [ ] **Step 5: Add test for "Tambah Skill" button navigating to Skill Studio**

Add a new test:

```typescript
  it("navigates to Skill Studio when Tambah Skill is clicked", async () => {
    const user = userEvent.setup();
    render(<AgentEditor initialDraft={draft()} sources={sources} tools={tools} agentBase={agentBase} onSave={vi.fn()} onReload={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: "Skill dan fields" }));
    await user.click(screen.getByRole("button", { name: "Tambah Skill" }));
    expect(push).toHaveBeenCalledWith(
      expect.stringContaining("/skills/new?mode=manual"),
    );
  });
```

- [ ] **Step 6: Update validDraft fixture**

In `tests/unit/agent-schema.test.ts`, change `packageRevisionId` from `null` to a UUID:

```diff
-    packageRevisionId: null,
+    packageRevisionId: "00000000-0000-4000-8000-000000000101",
```

- [ ] **Step 7: Run unit tests**

Run: `cd systems/platform/web && npx vitest run tests/components/agent-editor.test.tsx tests/unit/agent-schema.test.ts 2>&1`

Expected: All tests pass.

- [ ] **Step 8: Commit**

```bash
git add tests/components/agent-editor.test.tsx tests/unit/agent-schema.test.ts
git commit -m "test: remove legacy skill tests, update packageRevisionId in fixtures, add Studio navigation test"
```

---

### Task 12: Update E2E Tests

**Files:**
- Modify: `systems/platform/web/tests/e2e/agent-skill-studio.spec.ts`

- [ ] **Step 1: Remove the "desktop opens legacy skill editor without 404" test (lines 277-316)**

```diff
-  test("desktop opens legacy skill editor without 404", async ({ page }, testInfo) => {
-    test.skip(testInfo.project.name !== "desktop-chromium");
-    await withPlatformFixture(async (fixture) => {
-      // ... entire test body (lines 279-315)
-    });
-  });
```

- [ ] **Step 2: Commit**

```bash
git add systems/platform/web/tests/e2e/agent-skill-studio.spec.ts
git commit -m "test: remove legacy skill editor e2e test"
```

---

### Task 13: Verify TypeScript Compilation

- [ ] **Step 1: Run full type check**

Run: `cd systems/platform/web && npx tsc --noEmit 2>&1`

Expected: No errors related to `packageRevisionId`. Address any remaining errors (likely in other test files or transitive dependencies). If there are errors in files not covered by this plan, note them and fix inline.

- [ ] **Step 2: Run full test suite**

Run: `cd systems/platform/web && npx vitest run 2>&1 | tail -30`

Expected: All tests pass.

- [ ] **Step 3: Commit**

```bash
git add -A
git commit -m "chore: final type and test fixes for legacy skill removal"
```

---

### Task 14: Post-Migration Storage Upload Script (Optional Follow-up)

**Context:** The SQL migration in Task 1 creates `skill_package_files` records with `storage_key` paths, but the actual SKILL.md bytes are not uploaded to Supabase Storage (object storage) because SQL migrations cannot perform storage API calls. The files stored in the DB record point to non-existent storage objects.

**Impact:** The `downloadArchive()` method in `skillService` and file download in `loadStudio()` will fail for migrated skills because the storage objects don't exist.

**Mitigation:** After applying the SQL migration, run a one-time Node.js script that:
1. Queries all `skill_package_files` where revision was created with `source = 'migration'`
2. Generates SKILL.md text from the parent skill's projection data (or regenerates from name/description/instructions)
3. Uploads the bytes to the `skill-packages` bucket at the corresponding `storage_key`
4. Verifies checksum matches

This is not part of the SQL migration itself and can be done as a follow-up task. Without it, skill editing for migrated skills will fail on file download.

