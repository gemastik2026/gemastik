# Skill Pages and Web Scraping Rendering Fix Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the Manual, AI, Upload, existing Skill editor, Knowledge source dialog, and Web Scraping management flows open reliably without React Server Component boundary errors or legacy-skill 404s.

**Architecture:** Keep authentication and mutations in existing authenticated Server Actions, and pass only bound Server Action references across the Server Component/Client Component boundary. Centralize new-skill mode parsing and initial-state construction in a pure helper. Before navigating from an agent draft to a legacy Skill editor, persist the draft so the skill UUID exists; when the stored skill has no package revision, synthesize a canonical `SKILL.md` from its legacy projection so the existing editor can migrate it on first save.

**Tech Stack:** Next.js 16 App Router and Server Actions, React 19, TypeScript 6, Supabase, Vitest 4 with Testing Library, Playwright 1.61.

## Global Constraints

- Preserve the existing tenant authorization boundary: every Server Action must call `requireInstitutionAdmin(institutionSlug)` directly or call an existing action that does.
- Do not expose Supabase service credentials or tenant data in Client Component props.
- Do not add dependencies or migrations for this repair.
- Do not change the Knowledge source form behavior; it already opens successfully and must remain a regression check.
- Keep existing Indonesian Skill and Knowledge UI copy; Web Scraping copy may remain as currently implemented.
- Use bound Server Actions or functions containing `"use server"` whenever a function crosses from a Server Component into a Client Component.
- Preserve user-entered agent and skill state when a save or navigation request fails.
- Work around unrelated dirty-worktree changes; do not overwrite or reformat files outside this plan.

## File Structure

- Create `systems/platform/web/lib/skills/editor-state.ts`: pure source-mode parsing and new editor-state construction.
- Modify `systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/[agentId]/skills/actions.ts`: authenticated load and AI adapters with Client Component-compatible signatures.
- Modify `systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/[agentId]/skills/new/page.tsx`: pass bound Server Actions and mode-specific AI capability.
- Modify `systems/platform/web/components/skill-studio/skill-studio.tsx`: retain created skill/package/revision identifiers after the first save.
- Modify `systems/platform/web/components/agents/agent-editor.tsx`: save a clean legacy draft before navigating and use App Router navigation.
- Modify `systems/platform/web/components/agents/skills-section.tsx`: mark legacy editor navigation as requiring persistence.
- Modify `systems/platform/web/lib/skills/repository.ts`: return the legacy name, description, and instructions from `loadStudio`.
- Modify `systems/platform/web/lib/skills/service.ts`: synthesize a canonical `SKILL.md` for stored legacy skills.
- Modify `systems/platform/web/lib/skills/skill-md.ts`: provide the projection-to-markdown helper used by legacy migration.
- Modify `systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/web-scraping/page.tsx`: bind the existing run, pause, and disable Server Actions.
- Test with focused Vitest suites and the existing hosted Playwright fixture.

---

### Task 1: Mode-Aware New Skill Page with Serializable Server Actions

**Files:**
- Create: `systems/platform/web/lib/skills/editor-state.ts`
- Create: `systems/platform/web/tests/unit/skill-editor-state.test.ts`
- Modify: `systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/[agentId]/skills/actions.ts`
- Modify: `systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/[agentId]/skills/new/page.tsx`
- Modify: `systems/platform/web/components/skill-studio/skill-studio.tsx`
- Modify: `systems/platform/web/tests/components/skill-studio.test.tsx`
- Modify: `systems/platform/web/tests/e2e/agent-skill-studio.spec.ts`

**Interfaces:**
- Produces `parseSkillCreationSource(mode: string | undefined): SkillPackageSource`.
- Produces `createNewSkillEditorState(input: { agentId: string; lockVersion: number; source: SkillPackageSource }): SkillEditorState`.
- Produces `loadNewSkillAction(institutionSlug: string, agentId: string, source: SkillPackageSource): Promise<SkillEditorState>`.
- Produces `generateSkillStudioAction(institutionSlug: string, intent: "interview" | "improve_description", conversation: AiMessage[], files: SkillPackageFile[]): Promise<ManagementActionResult<SkillGeneratorResponseData>>`.
- Extends the accepted `SkillStudio.onSave` success data with optional `skillId`, `packageId`, and `revisionId`, while remaining compatible with existing tests that return only `lockVersion`.

- [ ] **Step 1: Write the failing pure-state tests**

Add `systems/platform/web/tests/unit/skill-editor-state.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import {
  createNewSkillEditorState,
  parseSkillCreationSource,
} from "@/lib/skills/editor-state";
import { parseSkillMarkdown } from "@/lib/skills/skill-md";

describe("new Skill editor state", () => {
  it.each([
    ["manual", "manual"],
    ["ai", "ai"],
    ["upload", "upload"],
    [undefined, "manual"],
    ["unknown", "manual"],
  ] as const)("maps mode %s to source %s", (mode, source) => {
    expect(parseSkillCreationSource(mode)).toBe(source);
  });

  it("creates a valid unsaved SKILL.md with the current agent lock", () => {
    const state = createNewSkillEditorState({
      agentId: "00000000-0000-4000-8000-000000000003",
      lockVersion: 7,
      source: "upload",
    });

    expect(state).toMatchObject({
      mode: "create",
      source: "upload",
      agentId: "00000000-0000-4000-8000-000000000003",
      skillId: null,
      packageId: null,
      packageRevisionId: null,
      expectedLockVersion: 7,
      activePath: "SKILL.md",
      dirty: false,
    });
    expect(parseSkillMarkdown(state.files[0].text!)).toMatchObject({
      frontmatter: { name: "skill-baru" },
    });
  });
});
```

- [ ] **Step 2: Run the new test and verify RED**

Run:

```bash
npm test --workspace @gemastik/platform-web -- tests/unit/skill-editor-state.test.ts
```

Expected: FAIL because `@/lib/skills/editor-state` does not exist.

- [ ] **Step 3: Implement the pure editor-state helper**

Create `systems/platform/web/lib/skills/editor-state.ts`:

```ts
import { createManualSkillMarkdown } from "./skill-md";
import { sha256 } from "./checksum";
import type {
  SkillEditorState,
  SkillPackageSource,
} from "./types";

export function parseSkillCreationSource(mode: string | undefined): SkillPackageSource {
  return mode === "ai" || mode === "upload" ? mode : "manual";
}

export function createNewSkillEditorState(input: {
  agentId: string;
  lockVersion: number;
  source: SkillPackageSource;
}): SkillEditorState {
  const text = createManualSkillMarkdown("skill-baru");
  const bytes = new TextEncoder().encode(text);

  return {
    mode: "create",
    source: input.source,
    agentId: input.agentId,
    skillId: null,
    packageId: null,
    packageRevisionId: null,
    stagedUploadId: null,
    expectedLockVersion: input.lockVersion,
    activePath: "SKILL.md",
    files: [{
      id: crypto.randomUUID(),
      path: "SKILL.md",
      mimeType: "text/markdown",
      byteSize: bytes.byteLength,
      checksum: sha256(bytes),
      isText: true,
      text,
      stagedFileToken: null,
    }],
    validation: { status: "valid", errors: [], warnings: [] },
    dirty: false,
  };
}
```

- [ ] **Step 4: Run the pure-state test and verify GREEN**

Run:

```bash
npm test --workspace @gemastik/platform-web -- tests/unit/skill-editor-state.test.ts
```

Expected: PASS for all source-mode and state-construction cases.

- [ ] **Step 5: Write the failing SkillStudio identifier-retention test**

Append to `systems/platform/web/tests/components/skill-studio.test.tsx`:

```tsx
it("reuses identifiers returned by the first create save", async () => {
  const user = userEvent.setup();
  const onSave = vi.fn()
    .mockResolvedValueOnce({
      status: "success",
      message: "Skill tersimpan.",
      data: {
        lockVersion: 2,
        skillId: "00000000-0000-4000-8000-000000000201",
        packageId: "00000000-0000-4000-8000-000000000202",
        revisionId: "00000000-0000-4000-8000-000000000203",
      },
    })
    .mockResolvedValueOnce({
      status: "success",
      message: "Skill tersimpan.",
      data: { lockVersion: 3 },
    });

  render(
    <SkillStudio
      initialState={createManualStudioFixture()}
      onSave={onSave}
      onReload={vi.fn()}
      onInspect={vi.fn()}
      basePath="/workspace/test/agent/123"
    />,
  );

  await user.type(screen.getByLabelText("Edit SKILL.md"), " pertama");
  await user.click(screen.getByRole("button", { name: "Simpan skill" }));
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Tersimpan"));

  await user.type(screen.getByLabelText("Edit SKILL.md"), " kedua");
  await user.click(screen.getByRole("button", { name: "Simpan skill" }));
  await waitFor(() => expect(onSave).toHaveBeenCalledTimes(2));

  expect(onSave.mock.calls[1][0]).toMatchObject({
    skillId: "00000000-0000-4000-8000-000000000201",
    packageId: "00000000-0000-4000-8000-000000000202",
    packageRevisionId: "00000000-0000-4000-8000-000000000203",
    expectedLockVersion: 2,
  });
});
```

- [ ] **Step 6: Run the component test and verify RED**

Run:

```bash
npm test --workspace @gemastik/platform-web -- tests/components/skill-studio.test.tsx
```

Expected: FAIL because the second save still receives `skillId: null`, `packageId: null`, and `packageRevisionId: null`.

- [ ] **Step 7: Retain created identifiers in SkillStudio**

In `systems/platform/web/components/skill-studio/skill-studio.tsx`, define the save-success shape and update the successful replacement:

```ts
type SkillSaveData = {
  lockVersion: number;
  skillId?: string;
  packageId?: string;
  revisionId?: string;
};
```

Use it in both the prop and local outcome:

```ts
onSave: (state: SkillEditorState) => Promise<ManagementActionResult<SkillSaveData>>;
```

Replace the successful dispatch state with:

```ts
state: {
  ...state,
  skillId: result.data.skillId ?? state.skillId,
  packageId: result.data.packageId ?? state.packageId,
  packageRevisionId: result.data.revisionId ?? state.packageRevisionId,
  expectedLockVersion: result.data.lockVersion,
  dirty: false,
},
```

- [ ] **Step 8: Add authenticated load and AI adapter Server Actions**

In `systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/[agentId]/skills/actions.ts`, import the helper and AI component types:

```ts
import { createNewSkillEditorState } from "@/lib/skills/editor-state";
import type {
  AiMessage,
  SkillGeneratorResponseData,
} from "@/components/skill-studio/ai-panel";
```

Add these actions:

```ts
export async function loadNewSkillAction(
  institutionSlug: string,
  agentId: string,
  source: SkillPackageSource,
): Promise<SkillEditorState> {
  const { membership } = await requireInstitutionAdmin(institutionSlug);
  const repository = createSupabaseSkillRepository();
  const context = await repository.loadAgentContext({
    institutionId: membership.institutionId,
    agentId: z.string().uuid().parse(agentId),
    skillId: null,
  });
  if (!context) throw new Error("Agent tidak ditemukan.");
  return createNewSkillEditorState({
    agentId,
    lockVersion: context.lockVersion,
    source,
  });
}

export async function generateSkillStudioAction(
  institutionSlug: string,
  intent: "interview" | "improve_description",
  conversation: AiMessage[],
  files: SkillPackageFile[],
): Promise<ManagementActionResult<SkillGeneratorResponseData>> {
  return generateSkillAction(institutionSlug, {
    intent,
    conversation,
    files: files.flatMap((file) =>
      file.isText && file.text !== null
        ? [{ path: file.path, text: file.text }]
        : [],
    ),
  });
}
```

Also add `SkillPackageSource` to the existing type import from `@/lib/skills/types`.

- [ ] **Step 9: Replace inline callbacks in NewSkillPage**

In `systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/[agentId]/skills/new/page.tsx`:

1. Remove unused `normalizeSkillName`, `sha256`, and local state-building code.
2. Import `createNewSkillEditorState` and `parseSkillCreationSource`.
3. Import `saveSkillAction`, `loadNewSkillAction`, and `generateSkillStudioAction`.
4. Parse the mode and build the state:

```ts
const { mode } = await searchParams;
const source = parseSkillCreationSource(mode);
const initialState = createNewSkillEditorState({
  agentId,
  lockVersion: agentContext.lockVersion,
  source,
});
```

5. Bind authenticated actions:

```ts
const onSave = saveSkillAction.bind(null, institutionSlug);
const onReload = loadNewSkillAction.bind(null, institutionSlug, agentId, source);
const onGenerate = generateSkillStudioAction.bind(
  null,
  institutionSlug,
  "interview",
);
const onImproveDescription = generateSkillStudioAction.bind(
  null,
  institutionSlug,
  "improve_description",
);
```

6. Pass only Server Action references:

```tsx
<SkillStudio
  initialState={initialState}
  onSave={onSave}
  onReload={onReload}
  onInspect={inspectSkillUploadAction.bind(null, institutionSlug)}
  onAiGenerate={source === "ai" ? onGenerate : undefined}
  onAiImproveDescription={source === "ai" ? onImproveDescription : undefined}
  basePath={`/workspace/${institutionSlug}/agent/${agentId}`}
/>
```

- [ ] **Step 10: Add a failing route-level Playwright regression**

In `systems/platform/web/tests/e2e/agent-skill-studio.spec.ts`, add:

```ts
test("desktop opens manual, AI, and upload creation modes", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium");
  await withPlatformFixture(async (fixture) => {
    await login(page, fixture.emails.platform);
    await createInstitutionAndInvite(page, fixture, {
      name: `Mode Tenant ${fixture.tag}`,
      slug: `modes-${fixture.tag}`,
      email: fixture.emails.tenantA,
    });
    await page.context().clearCookies();
    await login(page, fixture.emails.tenantA);
    const base = `/workspace/modes-${fixture.tag}`;
    const agentId = await createAgent(page, fixture, base);

    await page.goto(`${base}/agent/${agentId}/skills/new?mode=manual`);
    await expect(page.getByRole("heading", { name: "Buat Skill Baru" })).toBeVisible();
    await expect(page.getByLabel("Nama skill")).toBeVisible();

    await page.goto(`${base}/agent/${agentId}/skills/new?mode=ai`);
    await expect(page.getByRole("textbox", { name: /Masukkan jawaban/i })).toBeVisible();

    await page.goto(`${base}/agent/${agentId}/skills/new?mode=upload`);
    await expect(page.getByLabel("Pilih file paket skill")).toBeVisible();

    for (const mode of ["manual", "ai", "upload"]) {
      await page.goto(`${base}/agent/${agentId}/skills/new?mode=${mode}`);
      await expect(page.getByText("Halaman tidak dapat dimuat")).toHaveCount(0);
    }
  });
});
```

- [ ] **Step 11: Verify Task 1**

Run:

```bash
npm test --workspace @gemastik/platform-web -- \
  tests/unit/skill-editor-state.test.ts \
  tests/components/skill-studio.test.tsx
npm run typecheck --workspace @gemastik/platform-web
RUN_PLATFORM_E2E=true \
SUPABASE_AUTH_TEST_NO_EMAIL=true \
SUPABASE_TEST_TARGET_CONFIRMED=true \
npm run test:e2e --workspace @gemastik/platform-web -- \
  tests/e2e/agent-skill-studio.spec.ts \
  --project=desktop-chromium
```

Expected: unit/component suites pass, TypeScript passes, and all three creation modes render without the RSC event-handler error.

- [ ] **Step 12: Commit Task 1**

```bash
git add \
  systems/platform/web/lib/skills/editor-state.ts \
  systems/platform/web/tests/unit/skill-editor-state.test.ts \
  'systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/[agentId]/skills/actions.ts' \
  'systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/[agentId]/skills/new/page.tsx' \
  systems/platform/web/components/skill-studio/skill-studio.tsx \
  systems/platform/web/tests/components/skill-studio.test.tsx \
  systems/platform/web/tests/e2e/agent-skill-studio.spec.ts
git commit -m "fix(platform): open all skill creation modes"
```

---

### Task 2: Persist and Migrate Legacy Skills Before Opening the Editor

**Files:**
- Modify: `systems/platform/web/components/agents/agent-editor.tsx`
- Modify: `systems/platform/web/components/agents/skills-section.tsx`
- Modify: `systems/platform/web/tests/components/agent-editor.test.tsx`
- Modify: `systems/platform/web/lib/skills/skill-md.ts`
- Modify: `systems/platform/web/lib/skills/repository.ts`
- Modify: `systems/platform/web/lib/skills/service.ts`
- Modify: `systems/platform/web/tests/unit/skill-md.test.ts`
- Modify: `systems/platform/web/tests/unit/skill-revision-service.test.ts`
- Modify: `systems/platform/web/tests/e2e/agent-skill-studio.spec.ts`

**Interfaces:**
- Produces `createSkillMarkdownFromProjection(projection: SkillProjection): string`.
- Extends `StoredStudioData` with `projection: SkillProjection`.
- Changes `SkillsSection.onNavigateToStudio` to `(href: string, options?: { ensurePersisted?: boolean }) => void`.
- Uses `useRouter().push(href)` for successful client navigation.

- [ ] **Step 1: Write the failing projection conversion test**

In `systems/platform/web/tests/unit/skill-md.test.ts`, import `createSkillMarkdownFromProjection` and add:

```ts
it("converts a legacy projection to canonical SKILL.md", () => {
  const markdown = createSkillMarkdownFromProjection({
    name: "Layanan PPID",
    description: "",
    instructions: "",
  });

  expect(projectSkillMarkdown(markdown)).toEqual({
    name: "layanan-ppid",
    description: "Jelaskan kapan Skill ini harus digunakan.",
    instructions: "",
  });
});
```

- [ ] **Step 2: Run the markdown test and verify RED**

Run:

```bash
npm test --workspace @gemastik/platform-web -- tests/unit/skill-md.test.ts
```

Expected: FAIL because `createSkillMarkdownFromProjection` is not exported.

- [ ] **Step 3: Implement the projection conversion**

In `systems/platform/web/lib/skills/skill-md.ts`, add:

```ts
export function createSkillMarkdownFromProjection(projection: SkillProjection) {
  return serializeSkillMarkdown({
    frontmatter: {
      name: normalizeSkillName(projection.name),
      description: projection.description.trim()
        || "Jelaskan kapan Skill ini harus digunakan.",
    },
    body: projection.instructions,
  });
}
```

- [ ] **Step 4: Write the failing legacy-load service test**

In `systems/platform/web/tests/unit/skill-revision-service.test.ts`, add:

```ts
it("opens a stored legacy skill as a canonical editable SKILL.md", async () => {
  const repo = repository();
  vi.mocked(repo.loadStudio).mockResolvedValue({
    agentId: "00000000-0000-4000-8000-000000000003",
    skillId: "00000000-0000-4000-8000-000000000004",
    packageId: null,
    revisionId: null,
    lockVersion: 5,
    source: "manual",
    specFlavor: "generic",
    validation: { status: "valid", errors: [], warnings: [] },
    projection: {
      name: "Layanan PPID",
      description: "",
      instructions: "",
    },
    files: [],
  });

  const state = await createSkillRevisionService(repo).load({
    institutionId: "00000000-0000-4000-8000-000000000002",
    agentId: "00000000-0000-4000-8000-000000000003",
    skillId: "00000000-0000-4000-8000-000000000004",
  });

  expect(state).toMatchObject({
    mode: "create",
    skillId: "00000000-0000-4000-8000-000000000004",
    packageId: null,
    packageRevisionId: null,
    activePath: "SKILL.md",
  });
  expect(projectSkillMarkdown(state.files[0].text!)).toEqual({
    name: "layanan-ppid",
    description: "Jelaskan kapan Skill ini harus digunakan.",
    instructions: "",
  });
});
```

Import `projectSkillMarkdown` at the top of the test.

- [ ] **Step 5: Run the service test and verify RED**

Run:

```bash
npm test --workspace @gemastik/platform-web -- tests/unit/skill-revision-service.test.ts
```

Expected: FAIL because `StoredStudioData` has no `projection` and `load()` returns no files for a legacy skill.

- [ ] **Step 6: Return legacy projection from the repository**

In `systems/platform/web/lib/skills/repository.ts`:

1. Add `projection: SkillProjection` to `StoredStudioData`.
2. Import `SkillProjection`.
3. Change the skill query in `loadStudio`:

```ts
.select("id, name, description, instructions, package_id, package_revision_id")
```

4. Return:

```ts
projection: {
  name: skill.name,
  description: skill.description,
  instructions: skill.instructions,
},
```

5. When `skill.package_revision_id` has file rows, hydrate text files before returning `StoredStudioData`:

```ts
files = await Promise.all(fileRows.map(async (row) => {
  let text: string | null = null;
  if (row.is_text) {
    const { data, error } = await supabase.storage
      .from(BUCKET)
      .download(row.storage_key);
    if (error) throw error;
    const bytes = new Uint8Array(await data.arrayBuffer());
    if (sha256(bytes) !== row.checksum) {
      throw new Error("Checksum file tersimpan tidak cocok.");
    }
    text = new TextDecoder().decode(bytes);
  }
  return {
    id: row.id,
    path: row.path,
    mimeType: row.mime_type,
    byteSize: row.byte_size,
    checksum: row.checksum,
    isText: row.is_text,
    text,
    stagedFileToken: null,
    storageKey: row.storage_key,
  };
}));
```

Import `sha256` from `./checksum`. Keep binary file content as `text: null`; the editor displays binary metadata rather than serializing bytes to the browser.

- [ ] **Step 7: Synthesize the legacy entrypoint in the service**

In `systems/platform/web/lib/skills/service.ts`, import `createSkillMarkdownFromProjection`, `sha256`, and `randomUUID` if not already imported. Replace the `files` declaration inside `load()` with:

```ts
const files = studio.files.map(({ storageKey: _storageKey, ...file }) => file);
if (files.length === 0 && studio.packageId === null) {
  const text = createSkillMarkdownFromProjection(studio.projection);
  const bytes = new TextEncoder().encode(text);
  files.push({
    id: randomUUID(),
    path: "SKILL.md",
    mimeType: "text/markdown",
    byteSize: bytes.byteLength,
    checksum: sha256(bytes),
    isText: true,
    text,
    stagedFileToken: null,
  });
}
```

Keep `mode: studio.packageId ? "edit" : "create"` so the first save migrates the existing skill ID into a package revision.

- [ ] **Step 8: Update all StoredStudioData test fixtures**

Search:

```bash
rg -n "loadStudio.*mockResolvedValue|StoredStudioData" systems/platform/web/tests
```

For every complete `StoredStudioData` fixture, add a literal projection:

```ts
projection: {
  name: "layanan-ppid",
  description: "Menjawab layanan PPID.",
  instructions: "Gunakan sumber resmi.",
},
```

Do not compute expected values with `createSkillMarkdownFromProjection`; keep test expectations independent.

- [ ] **Step 9: Write the failing clean-legacy navigation test**

In `systems/platform/web/tests/components/agent-editor.test.tsx`, hoist and expose the router mock:

```ts
const { push } = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push }),
}));
```

Add:

```tsx
it("persists a clean legacy skill before opening its editor", async () => {
  const user = userEvent.setup();
  const onSave = vi.fn<SaveHandler>().mockResolvedValue({
    status: "success",
    message: "Draft tersimpan.",
    data: { lockVersion: 4 },
  });

  render(
    <AgentEditor
      initialDraft={draft()}
      sources={sources}
      tools={tools}
      agentBase={agentBase}
      onSave={onSave}
      onReload={vi.fn()}
    />,
  );

  await user.click(screen.getByRole("button", { name: "Skill dan fields" }));
  await user.click(screen.getByRole("button", { name: "Buka Skill editor" }));

  await waitFor(() => expect(onSave).toHaveBeenCalledWith(
    expect.objectContaining({
      skills: expect.arrayContaining([
        expect.objectContaining({ id: validDraft.skills[0].id }),
      ]),
    }),
    validDraft.lockVersion,
  ));
  await waitFor(() => expect(push).toHaveBeenCalledWith(
    `${agentBase}/skills/${validDraft.skills[0].id}`,
  ));
});
```

Reset `push` in the suite setup:

```ts
beforeEach(() => {
  push.mockReset();
});
```

- [ ] **Step 10: Run the navigation test and verify RED**

Run:

```bash
npm test --workspace @gemastik/platform-web -- tests/components/agent-editor.test.tsx
```

Expected: FAIL because a clean draft navigates with `window.location.href` without calling `onSave`.

- [ ] **Step 11: Mark legacy editor navigation as requiring persistence**

In `systems/platform/web/components/agents/skills-section.tsx`, introduce:

```ts
type StudioNavigationOptions = { ensurePersisted?: boolean };
type StudioNavigation = (
  href: string,
  options?: StudioNavigationOptions,
) => void;
```

Use `StudioNavigation` for both `onNavigateToStudio` prop declarations. Change the editor button:

```tsx
onClick={() => onNavigateToStudio(
  `${agentBase}/skills/${skill.id}`,
  { ensurePersisted: !skill.packageRevisionId },
)}
```

- [ ] **Step 12: Save then navigate from AgentEditor**

In `systems/platform/web/components/agents/agent-editor.tsx`:

1. Import `useRouter` from `next/navigation`.
2. Create `const router = useRouter();`.
3. Extract a function that saves the current draft and navigates:

```ts
const persistAndNavigate = async (href: string) => {
  setSavingForNav(true);
  const draft = form.getValues();
  const result = await onSave(draft, draft.lockVersion);
  if (result.status === "success") {
    form.reset({ ...draft, lockVersion: result.data.lockVersion });
    router.push(href);
  } else {
    setOutcome(result);
    if (result.status === "conflict") {
      setConflict({ local: draft, latest: null });
    }
  }
  setSavingForNav(false);
  setPendingNav(null);
};
```

4. Change the navigation handler:

```ts
const handleNavigateToStudio = (
  href: string,
  options?: { ensurePersisted?: boolean },
) => {
  if (form.formState.isDirty) {
    setPendingNav(href);
    return;
  }
  if (options?.ensurePersisted) {
    void persistAndNavigate(href);
    return;
  }
  router.push(href);
};
```

5. Make `saveAndNavigate` call `persistAndNavigate(pendingNav!)` after form validation.
6. Replace the “Buang dan buka” assignment with `router.push(pendingNav!)`.
7. Disable the Skill buttons or expose the existing saving status while `savingForNav` is true, so repeated clicks cannot issue duplicate saves.

- [ ] **Step 13: Add the hosted legacy editor regression**

In `systems/platform/web/tests/e2e/agent-skill-studio.spec.ts`, add this sequence after `const agentId = await createAgent(page, fixture, base);` in a desktop fixture:

```ts
await page.goto(`${base}/agent/${agentId}`);
await page.getByRole("button", { name: "Skill dan fields" }).click();
await page.getByRole("button", { name: "Buka Skill editor" }).click();
await expect(page).toHaveURL(/\/skills\/[0-9a-f-]{36}$/i);
const legacyEditorUrl = page.url();
await expect(page.getByRole("heading", { name: "Buat Skill Baru" })).toBeVisible();
await expect(page.getByLabel("Edit SKILL.md")).toBeVisible();
await expect(page.getByText("Halaman tidak ditemukan")).toHaveCount(0);

const migratedText = `---
name: migrated-${fixture.tag}
description: Migrated legacy Skill.
---
Gunakan sumber resmi setelah migrasi.
`;
await page.getByLabel("Edit SKILL.md").fill(migratedText);
await page.getByRole("button", { name: "Simpan skill" }).click();
await expect(page.getByRole("status")).toHaveText("Tersimpan", {
  timeout: 15_000,
});

await page.goto(legacyEditorUrl);
await expect(page.getByRole("heading", { name: "Edit Skill" })).toBeVisible();
await expect(page.getByLabel("Edit SKILL.md")).toHaveValue(migratedText);
```

- [ ] **Step 14: Verify Task 2**

Run:

```bash
npm test --workspace @gemastik/platform-web -- \
  tests/unit/skill-md.test.ts \
  tests/unit/skill-revision-service.test.ts \
  tests/components/agent-editor.test.tsx
npm run typecheck --workspace @gemastik/platform-web
RUN_PLATFORM_E2E=true \
SUPABASE_AUTH_TEST_NO_EMAIL=true \
SUPABASE_TEST_TARGET_CONFIRMED=true \
npm run test:e2e --workspace @gemastik/platform-web -- \
  tests/e2e/agent-skill-studio.spec.ts \
  --project=desktop-chromium
```

Expected: legacy projection, clean-draft persistence, and hosted editor journey pass; the editor no longer returns 404.

- [ ] **Step 15: Commit Task 2**

```bash
git add \
  systems/platform/web/components/agents/agent-editor.tsx \
  systems/platform/web/components/agents/skills-section.tsx \
  systems/platform/web/tests/components/agent-editor.test.tsx \
  systems/platform/web/lib/skills/skill-md.ts \
  systems/platform/web/lib/skills/repository.ts \
  systems/platform/web/lib/skills/service.ts \
  systems/platform/web/tests/unit/skill-md.test.ts \
  systems/platform/web/tests/unit/skill-revision-service.test.ts \
  systems/platform/web/tests/e2e/agent-skill-studio.spec.ts
git commit -m "fix(platform): persist legacy skills before editing"
```

---

### Task 3: Web Scraping Page Server Action Boundary

**Files:**
- Modify: `systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/web-scraping/page.tsx`
- Modify: `systems/platform/web/tests/e2e/agent-skill-studio.spec.ts`

**Interfaces:**
- Consumes existing `runNowAction(institutionSlug: string, configId: string): Promise<void>`.
- Consumes existing `pauseConfigurationAction(institutionSlug: string, configId: string): Promise<void>`.
- Consumes existing `disableConfigurationAction(institutionSlug: string, configId: string): Promise<void>`.
- Keeps `ConfigurationList` unchanged.

- [ ] **Step 1: Write the failing hosted boundary regression**

In `systems/platform/web/tests/e2e/agent-skill-studio.spec.ts`, add:

```ts
test("desktop opens Knowledge source and Web Scraping surfaces", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chromium");
  await withPlatformFixture(async (fixture) => {
    await login(page, fixture.emails.platform);
    await createInstitutionAndInvite(page, fixture, {
      name: `Boundary Tenant ${fixture.tag}`,
      slug: `boundary-${fixture.tag}`,
      email: fixture.emails.tenantA,
    });
    await page.context().clearCookies();
    await login(page, fixture.emails.tenantA);
    const base = `/workspace/boundary-${fixture.tag}`;

    await page.goto(`${base}/knowledge`);
    await page.getByRole("button", { name: "Tambah sumber" }).click();
    await expect(page.getByRole("dialog", { name: "Tambahkan sumber" })).toBeVisible();
    await page.getByRole("button", { name: "Close" }).click();

    await page.getByRole("link", { name: "Web Scraping" }).click();
    await expect(page).toHaveURL(`${base}/knowledge/web-scraping`);
    await expect(page.getByRole("heading", { name: "Web Scraping" })).toBeVisible();
    await expect(page.getByText("Halaman tidak dapat dimuat")).toHaveCount(0);
    await expect(page.getByRole("link", { name: "New Configuration" })).toBeVisible();
  });
});
```

- [ ] **Step 2: Run the boundary test and verify RED**

Run:

```bash
RUN_PLATFORM_E2E=true \
SUPABASE_AUTH_TEST_NO_EMAIL=true \
SUPABASE_TEST_TARGET_CONFIRMED=true \
npm run test:e2e --workspace @gemastik/platform-web -- \
  tests/e2e/agent-skill-studio.spec.ts \
  --project=desktop-chromium
```

Expected: FAIL on the Web Scraping heading with “Event handlers cannot be passed to Client Component props.” The Knowledge dialog assertion passes.

- [ ] **Step 3: Bind the existing Web Scraping Server Actions**

In `systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/web-scraping/page.tsx`, import:

```ts
import {
  disableConfigurationAction,
  pauseConfigurationAction,
  runNowAction,
} from "./actions";
```

Replace the inline callbacks:

```tsx
<ConfigurationList
  items={[]}
  onRunNow={runNowAction.bind(null, institutionSlug)}
  onPause={pauseConfigurationAction.bind(null, institutionSlug)}
  onDisable={disableConfigurationAction.bind(null, institutionSlug)}
/>
```

Do not add client wrappers and do not weaken authentication; each bound action already validates the current actor and institution.

- [ ] **Step 4: Verify Task 3**

Run:

```bash
npm run typecheck --workspace @gemastik/platform-web
RUN_PLATFORM_E2E=true \
SUPABASE_AUTH_TEST_NO_EMAIL=true \
SUPABASE_TEST_TARGET_CONFIRMED=true \
npm run test:e2e --workspace @gemastik/platform-web -- \
  tests/e2e/management-page-boundaries.spec.ts \
  --project=desktop-chromium
```

Expected: TypeScript passes; Knowledge dialog and Web Scraping page both render; no framework error boundary appears.

- [ ] **Step 5: Commit Task 3**

```bash
git add \
  'systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/web-scraping/page.tsx' \
  systems/platform/web/tests/e2e/agent-skill-studio.spec.ts
git commit -m "fix(platform): render web scraping management page"
```

---

### Task 4: Full Regression and Browser QA

**Files:**
- Verify only; do not create committed screenshots, traces, or temporary scripts.

**Interfaces:**
- Consumes all Task 1–3 behavior.
- Produces verification evidence for desktop and mobile management flows.

- [ ] **Step 1: Run focused unit and component suites**

```bash
npm test --workspace @gemastik/platform-web -- \
  tests/unit/skill-editor-state.test.ts \
  tests/unit/skill-md.test.ts \
  tests/unit/skill-revision-service.test.ts \
  tests/components/skill-studio.test.tsx \
  tests/components/agent-editor.test.tsx
```

Expected: all focused suites pass with no unhandled React errors.

- [ ] **Step 2: Run the complete platform-web static checks**

```bash
npm run lint --workspace @gemastik/platform-web
npm run typecheck --workspace @gemastik/platform-web
npm run build --workspace @gemastik/platform-web
```

Expected: all commands exit 0. The build must not emit the RSC event-handler serialization error.

- [ ] **Step 3: Run desktop and mobile hosted regressions**

```bash
RUN_PLATFORM_E2E=true \
SUPABASE_AUTH_TEST_NO_EMAIL=true \
SUPABASE_TEST_TARGET_CONFIRMED=true \
npm run test:e2e --workspace @gemastik/platform-web -- \
  tests/e2e/agent-skill-studio.spec.ts \
  --project=desktop-chromium \
  --project=mobile-chromium
```

Expected: creation modes, legacy editor, Knowledge dialog, and Web Scraping page pass on both viewports. If a test is intentionally desktop-only, its mobile project reports skipped rather than failed.

- [ ] **Step 4: Validate the running app with Playwright CLI**

Using the existing local app and an institution-admin session:

```bash
playwright-cli open http://localhost:3000/login
playwright-cli resize 1440 1000
```

Exercise this exact flow:

```text
/login
→ /workspace/ppid/agent
→ open an agent
→ Skill dan fields
→ Tambah Skill → Buat manual
→ back → Tambah Skill → Buat dengan AI
→ back → Tambah Skill → Unggah Skill
→ back → Buka Skill editor
→ /workspace/ppid/knowledge → Tambah sumber
→ Web Scraping
```

For every destination, capture a fresh snapshot and run:

```bash
playwright-cli console error
```

Required observations:

- The URL matches the selected action.
- The page contains meaningful controls rather than a blank shell.
- “Halaman tidak dapat dimuat” and “Halaman tidak ditemukan” are absent.
- No relevant React, Next.js, or application console error appears.
- Manual shows “Nama skill”.
- AI shows the AI conversation input.
- Upload shows “Pilih file paket skill”.
- Existing editor shows editable `SKILL.md`.
- Knowledge shows the “Tambahkan sumber” dialog.
- Web Scraping shows its heading and “New Configuration” link.

- [ ] **Step 5: Repeat the visual smoke check at mobile width**

```bash
playwright-cli resize 390 844
playwright-cli reload
```

Repeat Knowledge dialog, Web Scraping navigation, one creation mode, and existing Skill editor. Confirm there is no horizontal clipping:

```bash
playwright-cli eval "document.documentElement.scrollWidth <= document.documentElement.clientWidth"
```

Expected: `true` on every checked page.

- [ ] **Step 6: Review the final diff**

```bash
git diff --check
git status --short
git diff -- \
  systems/platform/web/lib/skills \
  systems/platform/web/components/agents \
  systems/platform/web/components/skill-studio \
  'systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/[agentId]/skills' \
  'systems/platform/web/app/(management)/workspace/[institutionSlug]/knowledge/web-scraping' \
  systems/platform/web/tests
```

Confirm only plan-scoped changes are staged or committed, no credentials appear in the diff, and unrelated pre-existing modifications remain untouched.

- [ ] **Step 7: Route any discovered regression back to its owning task**

If verification fails, return to the task that owns the failing behavior, add a test that reproduces that exact failure, implement the minimum correction, rerun that task’s verification commands, and amend that task’s commit before repeating Task 4. If every command passes, leave the verified commits unchanged.
