# Skill Creator Autopilot and Manual Routes Test Plan

## Application Overview

The Skills administration surface provides a full-page manual editor and a
separate, autopilot-only Skill Creator. The journeys below verify that navigation,
visible controls, create/edit lifecycle, resource scope, and save behavior remain
separate from a user's point of view.

## Test Scenarios

### 1. Platform Skill Routes

**Seed:** `tests/e2e/skill-creator-seed.spec.ts`

#### 1.1. platform-opens-manual-create-page

**File:** `tests/e2e/skill-creator-routes/platform-opens-manual-create-page.spec.ts`

**Steps:**
  1. Open the platform Skills collection as a platform administrator.
    - expect: `Tambah Skill` and `Skill Creator` are both visible.
  2. Select `Tambah Skill`.
    - expect: the URL ends with `/platform/skills/new`.
    - expect: the full manual Skill editor is visible.
    - expect: the Creator transcript and activity stream are absent.

#### 1.2. platform-opens-autopilot-create-page

**File:** `tests/e2e/skill-creator-routes/platform-opens-autopilot-create-page.spec.ts`

**Steps:**
  1. Open the platform Skills collection as a platform administrator.
  2. Select `Skill Creator`.
    - expect: the URL ends with `/platform/skills/creator/new`.
    - expect: the Skill Creator composer and activity stream are visible.
    - expect: no `Kolaboratif` control is present.
    - expect: no mode selector or editable file textbox is present.

#### 1.3. platform-creates-exactly-one-skill

**File:** `tests/e2e/skill-creator-routes/platform-creates-exactly-one-skill.spec.ts`

**Steps:**
  1. Record the current platform Skill rows and open `Skill Creator`.
  2. Ask Creator to build one uniquely named test Skill and wait until the draft is ready.
    - expect: Creator reports a reviewable draft without asking for routine approval.
  3. Save the draft.
    - expect: the browser navigates to `/platform/skills/[newSkillId]`.
    - expect: the full manual editor contains the generated package.
  4. Return to the platform Skills collection and search for the unique name.
    - expect: exactly one new row exists for the created Skill.

#### 1.4. platform-edits-only-the-selected-skill

**File:** `tests/e2e/skill-creator-routes/platform-edits-only-the-selected-skill.spec.ts`

**Steps:**
  1. Record the selected Skill ID, lock/revision evidence, and total matching Skill rows.
  2. Open the selected row menu and choose `Buka di Skill Creator`.
    - expect: the URL ends with `/platform/skills/creator/[selectedSkillId]`.
  3. Ask Creator to update the existing Skill description and wait until ready.
    - expect: the resulting artifact still represents the selected Skill package.
  4. Save the draft and return to the collection.
    - expect: the selected Skill has the requested update and a newer revision.
    - expect: the selected Skill ID is unchanged.
    - expect: no additional Skill row was created.

#### 1.5. platform-opens-existing-skill-manually

**File:** `tests/e2e/skill-creator-routes/platform-opens-existing-skill-manually.spec.ts`

**Steps:**
  1. Open a platform Skill row menu and choose `Buka`.
    - expect: the URL ends with `/platform/skills/[selectedSkillId]`.
    - expect: the full manual editor is visible.
    - expect: Skill Creator controls are absent.

### 2. Institution Skill Routes

**Seed:** `tests/e2e/skill-creator-seed.spec.ts`

#### 2.1. institution-separates-manual-and-creator-create-routes

**File:** `tests/e2e/skill-creator-routes/institution-separates-manual-and-creator-create-routes.spec.ts`

**Steps:**
  1. Open the seeded institution Skills collection as its administrator.
  2. Select `Tambah Skill`.
    - expect: the URL ends with `/workspace/[institutionSlug]/skills/new`.
    - expect: the full manual editor is visible.
  3. Return to the collection and select `Skill Creator`.
    - expect: the URL ends with `/workspace/[institutionSlug]/skills/creator/new`.
    - expect: Creator is visible without collaborative or manual-editor controls.

#### 2.2. institution-edits-only-the-selected-skill

**File:** `tests/e2e/skill-creator-routes/institution-edits-only-the-selected-skill.spec.ts`

**Steps:**
  1. Record a seeded institution Skill ID and the number of Skill rows.
  2. Choose `Buka di Skill Creator` for that Skill.
    - expect: the URL contains the same institution slug and selected Skill ID.
  3. Ask Creator to update the existing Skill and save the ready draft.
    - expect: the existing Skill has a newer revision.
    - expect: its Skill ID and institution owner are unchanged.
    - expect: no additional institution Skill row was created.

### 3. Availability and Failure Boundaries

**Seed:** `tests/e2e/skill-creator-seed.spec.ts`

#### 3.1. creator-disabled-keeps-manual-editor-available

**File:** `tests/e2e/skill-creator-routes/creator-disabled-keeps-manual-editor-available.spec.ts`

**Steps:**
  1. Start from a seed with Skill Creator disabled and open the Skills collection.
    - expect: `Tambah Skill` and existing `Buka` actions remain visible.
    - expect: `Skill Creator` and `Buka di Skill Creator` are absent.
  2. Open the manual create page.
    - expect: the full manual editor remains usable.
  3. Navigate to a Creator route.
    - expect: the route returns the application's not-found experience.

#### 3.2. creator-edit-conflict-never-creates-a-new-skill

**File:** `tests/e2e/skill-creator-routes/creator-edit-conflict-never-creates-a-new-skill.spec.ts`

**Steps:**
  1. Open an existing Skill in Creator and produce a ready edit draft.
  2. Change the same Skill from a separate seeded context to advance its revision.
  3. Attempt to save the stale Creator draft.
    - expect: a revision conflict is shown.
    - expect: the original target remains selected.
    - expect: no new Skill row is created as a fallback.

## Execution Notes

- Run each scenario from a fresh seed and never chain scenario state.
- Start the seed with `PLAYWRIGHT_HTML_OPEN=never npx playwright test <seed> --debug=cli`, then attach using `playwright-cli attach tw-...`.
- Use snapshot refs or role-based locators; do not use fixed sleeps or `networkidle`.
- Close the CLI session and stop the debug process after every scenario.
- Use the configured application runtime and AI plane for final acceptance; request interception must not fake create/edit lifecycle outcomes.
