# Workspace Skills Route Clean-Cut Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox syntax for tracking.

**Goal:** Remove workspace Agent management while keeping Skill management at a clean /skills URL backed by the singleton global agent.

**Architecture:** Keep Agent persistence, GLOBAL_AGENT_ID, runtime services, and Platform Skill management unchanged. Split the current workspace Agent route into Skill collection and Skill Studio action modules that resolve GLOBAL_AGENT_ID internally; expose only /workspace/[institutionSlug]/skills routes and delete the old /agent tree.

**Tech Stack:** Next.js 16 App Router, React 19, TypeScript, Supabase server actions, Vitest, Testing Library, Playwright.

## Global Constraints

- Workspace public routes must not contain an agentId; the singleton target is GLOBAL_AGENT_ID.
- The old workspace /agent route tree is removed with no redirect or compatibility page.
- Agent database rows, runtime loading, and Platform Skill pages remain intact.
- Workspace Skill mutations keep requireInstitutionManagementContext and the existing Skill lifecycle/revision services.
- Use existing scripts; do not add dependencies or change the database schema.
- Tests are updated before the implementation they protect and run after each route/action slice.

---

### Task 1: Lock the clean-cut UI and route contract with failing tests

**Files:**
- Modify: systems/platform/web/tests/components/admin-shell.test.tsx
- Modify: systems/platform/web/tests/unit/workspace-summary.test.ts
- Modify: systems/platform/web/tests/components/onboarding-checklist.test.tsx
- Modify: systems/platform/web/tests/components/skill-collection.test.tsx
- Modify: systems/platform/web/tests/components/institution-skills-page.test.ts
- Modify: systems/platform/web/tests/project-contract.test.ts
- Create: systems/platform/web/tests/components/workspace-overview.test.tsx

**Interfaces:**
- Consumes existing AdminShell, WorkspaceOverview, buildWorkspaceOverview, and Skill source contracts.
- Produces expectations for /skills, absence of Agent UI, Skill-facing overview copy, and the new route file set.

- [ ] Step 1: In admin-shell.test.tsx, use the workspace pathname /workspace/ppid/skills, assert the Skills link href is /workspace/ppid/skills, and assert no Agent link is rendered.

- [ ] Step 2: Add workspace-overview.test.tsx with a minimal operational view. Assert the rendered headings include Knowledge and Skill and do not include an Agent card heading.

- [ ] Step 3: Change workspace-summary.test.ts to expect missing/unconfigured-agent blockers to point at /workspace/ppid-bojonegoro/skills and use Skill-facing labels. Change onboarding-checklist.test.tsx sample data from Identitas agent and /agent to Skills and /skills.

- [ ] Step 4: Change institution-skills-page.test.ts to read app/(management)/workspace/[institutionSlug]/skills/page.tsx. Change the Skill Studio source contract in project-contract.test.ts to require the new skills/new/page.tsx and skills/[skillId]/page.tsx, and assert the old workspace Agent directory does not exist.

- [ ] Step 5: Change workspace Skill fixtures in skill-collection.test.tsx and Skill Studio tests from /workspace/.../agent/... to /workspace/.../skills.

- [ ] Step 6: Run the focused tests and confirm the expected failures:

~~~bash
npm run test --workspace @gemastik/platform-web -- tests/components/admin-shell.test.tsx tests/components/workspace-overview.test.tsx tests/unit/workspace-summary.test.ts tests/components/onboarding-checklist.test.tsx tests/components/institution-skills-page.test.ts tests/project-contract.test.ts
~~~

Expected failures identify the old navigation path, Agent card, old summary links, and missing new route files.

### Task 2: Create the clean workspace Skill collection route and actions

**Files:**
- Create: systems/platform/web/app/(management)/workspace/[institutionSlug]/skills/page.tsx
- Create: systems/platform/web/app/(management)/workspace/[institutionSlug]/skills/actions.ts
- Modify: systems/platform/web/components/admin/admin-shell.tsx
- Modify: systems/platform/web/components/admin/breadcrumbs.tsx
- Delete: systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/[agentId]/page.tsx
- Delete: systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/page.tsx
- Delete: systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/error.tsx
- Delete: systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/actions.ts

**Interfaces:**
- Consumes SkillCollection, getAgentSkillCollection, existing Skill services, GLOBAL_AGENT_ID, and requireInstitutionManagementContext.
- Produces a Workspace Skills page, loadSkillCollectionAction(institutionSlug), and lifecycle callbacks with the SkillCollection signature (skillId, lockVersion) => Promise<unknown>.

- [ ] Step 1: Implement the new collection page with requireInstitutionManagementContext, getAgentSkillCollection(management, GLOBAL_AGENT_ID), skillsBasePath /workspace/[institutionSlug]/skills, and existing SkillCollection.

- [ ] Step 2: Build skills/actions.ts from collection-facing functions in agent/actions.ts. Keep the server directive and auth boundary. loadSkillCollectionAction accepts only institutionSlug and resolves GLOBAL_AGENT_ID. Lifecycle actions accept institutionSlug, skillId, and lockVersion, call the existing publish/unpublish/archive/restore/hardDelete/duplicate services, and revalidate the workspace root and /skills path.

- [ ] Step 3: Do not carry saveAgentAction, loadLatestAgentAction, resolveAgentRedirectAction, Agent draft parsing, or Agent editor data loading into the new module. Delete the old Agent pages and actions.

- [ ] Step 4: Set the workspace navigation href to /workspace/[institutionSlug]/skills. Keep the label Skills. Remove the obsolete workspace agent breadcrumb mapping.

- [ ] Step 5: Run:

~~~bash
npm run test --workspace @gemastik/platform-web -- tests/components/admin-shell.test.tsx tests/components/skill-collection.test.tsx tests/components/institution-skills-page.test.ts tests/project-contract.test.ts
npm run typecheck --workspace @gemastik/platform-web
~~~

### Task 3: Move Skill Studio, Creator, and download routes under /skills

**Files:**
- Create: systems/platform/web/app/(management)/workspace/[institutionSlug]/skills/studio-actions.ts
- Create: systems/platform/web/app/(management)/workspace/[institutionSlug]/skills/new/page.tsx
- Create: systems/platform/web/app/(management)/workspace/[institutionSlug]/skills/[skillId]/page.tsx
- Create: systems/platform/web/app/(management)/workspace/[institutionSlug]/skills/[skillId]/download/route.ts
- Create: systems/platform/web/app/(management)/workspace/[institutionSlug]/skills/[skillId]/files/[fileId]/download/route.ts
- Delete: systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/[agentId]/skills/actions.ts
- Delete: systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/[agentId]/skills/new/page.tsx
- Delete: systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/[agentId]/skills/[skillId]/page.tsx
- Delete: systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/[agentId]/skills/[skillId]/download/route.ts
- Delete: systems/platform/web/app/(management)/workspace/[institutionSlug]/agent/[agentId]/skills/[skillId]/files/[fileId]/download/route.ts
- Modify: systems/platform/web/tests/components/skill-creator-pages.test.tsx

**Interfaces:**
- Consumes SkillStudio, SkillCreatorWorkspace, GLOBAL_AGENT_ID, repository/service APIs, and skills/actions.ts callbacks.
- Produces route handlers with params { institutionSlug } or { institutionSlug; skillId }; Studio actions use GLOBAL_AGENT_ID internally.

- [ ] Step 1: Update skill-creator-pages.test.tsx to mock the new skills/studio-actions module, import new route files, call them with params that omit agentId, and keep editor state agentId equal to GLOBAL_AGENT_ID.

- [ ] Step 2: Create studio-actions.ts from the nested Skill actions. Preserve Creator, manual Studio, upload, validation, MCP reference, and lifecycle behavior. Remove agentId parameters from loadLatestSkillAction, loadNewSkillAction, loadNewSkillStudioAction, loadLatestSkillStudioAction, duplicateSkillAction, publishSkillAction, unpublishSkillAction, archiveSkillAction, restoreSkillAction, and hardDeleteSkillAction. Use GLOBAL_AGENT_ID directly and set SkillEditorState.agentId to GLOBAL_AGENT_ID. Revalidate /workspace/[institutionSlug]/skills paths.

- [ ] Step 3: Create new and edit pages that call requireInstitutionManagementContext, load repository context with GLOBAL_AGENT_ID, pass agentId={GLOBAL_AGENT_ID} to client components, use basePath /workspace/[institutionSlug]/skills, and bind Studio actions without route agent arguments.

- [ ] Step 4: Move archive/file download handlers to the new route, parse only institutionSlug, skillId, and fileId, remove path-agent checks, pass GLOBAL_AGENT_ID to services, and preserve 404 responses.

- [ ] Step 5: Delete the old nested Studio tree. The filesystem must contain no app/(management)/workspace/[institutionSlug]/agent directory.

- [ ] Step 6: Run:

~~~bash
npm run test --workspace @gemastik/platform-web -- tests/components/skill-creator-pages.test.tsx tests/components/skill-studio.test.tsx tests/components/skill-collection.test.tsx tests/project-contract.test.ts
npm run typecheck --workspace @gemastik/platform-web
~~~

### Task 4: Remove Agent presentation and update workspace summary paths

**Files:**
- Modify: systems/platform/web/components/admin/workspace-overview.tsx
- Modify: systems/platform/web/lib/workspace/overview.ts
- Modify: systems/platform/web/app/(management)/workspace/[institutionSlug]/page.tsx
- Modify: systems/platform/web/tests/unit/workspace-summary.test.ts
- Modify: systems/platform/web/tests/components/workspace-overview.test.tsx
- Modify: systems/platform/web/tests/e2e/agent-skill-studio.spec.ts
- Modify: systems/platform/web/tests/e2e/skill-creator-workspace.spec.ts
- Modify: systems/platform/web/tests/e2e/management-accessibility.spec.ts
- Modify: systems/platform/web/tests/e2e/web-scraping.spec.ts
- Modify: systems/platform/web/tests/e2e/platform-skills-mcp.spec.ts
- Delete: systems/platform/web/tests/e2e/agent-management.spec.ts
- Delete: systems/platform/web/tests/components/agent-editor.test.tsx

**Interfaces:**
- Consumes unchanged WorkspaceOverviewViewModel counts and singleton readiness calculations.
- Produces a dashboard with Knowledge/MCP/Skill cards only, Skill-facing onboarding links, and e2e flows using /skills.

- [ ] Step 1: Delete the Agent CountCard from WorkspaceOverview. Keep Knowledge, MCP, Skill, and activity sections.

- [ ] Step 2: Preserve singleton readiness in buildWorkspaceOverview but point missing/unconfigured-agent blockers to /workspace/[institutionSlug]/skills. Use labels such as Invariant workspace belum siap, Lengkapi Skills, and Periksa Skills. Update the workspace page description to neutral operations/Skills language.

- [ ] Step 3: Delete agent-management.spec.ts because it asserts the removed Agent identity editor, redirect, and agent.saved workflow. Delete agent-editor.test.tsx because the component is no longer mounted by any route.

- [ ] Step 4: Replace e2e navigations from /agent and /agent/[agentId]/skills with /skills and /skills paths. Remove URL parsing used only to obtain the route Agent ID and steps that fill Agent identity fields. Keep Knowledge, MCP, Skill Studio, Creator, responsive, and accessibility assertions.

- [ ] Step 5: Run:

~~~bash
npm run test --workspace @gemastik/platform-web -- tests/components/admin-shell.test.tsx tests/components/workspace-overview.test.tsx tests/unit/workspace-summary.test.ts tests/components/onboarding-checklist.test.tsx tests/components/skill-creator-pages.test.tsx tests/project-contract.test.ts
~~~

### Task 5: Sweep stale Agent route references and verify the clean cut

**Files:**
- Modify remaining systems/platform/web/tests/** files with workspace route references.
- Modify remaining systems/platform/web/app/** or systems/platform/web/components/** files with workspace management route references.
- Test: systems/platform/web/tests/project-contract.test.ts

**Interfaces:**
- Consumes new route/action boundaries from Tasks 2–4.
- Produces a source tree where workspace management references /skills only; shared Agent domain/runtime references remain valid.

- [ ] Step 1: Run the route sweep:

~~~bash
rg -n --hidden -g '!node_modules' -g '!**/.next/**' -g '!*.lock' 'workspace/[^" ]*/agent|/workspace/[^" ]*/agent|app/\(management\)/workspace/\[institutionSlug\]/agent' systems/platform/web/app systems/platform/web/components systems/platform/web/lib systems/platform/web/tests
~~~

Expected: no workspace route links/imports point to /agent. Remaining agentId references are domain/runtime or internal singleton fields, not public workspace route params.

- [ ] Step 2: Update every stale Skill collection, Skill Studio, scraping, MCP, accessibility, or source-contract reference to /skills and the new action module. Leave tests that intentionally exercise GLOBAL_AGENT_ID at the service/database boundary unchanged.

- [ ] Step 3: Run:

~~~bash
npm run lint --workspace @gemastik/platform-web
npm run typecheck --workspace @gemastik/platform-web
npm test --workspace @gemastik/platform-web
~~~

- [ ] Step 4: Commit:

~~~bash
git add systems/platform/web docs/superpowers/plans/2026-08-12-workspace-skills-route-clean-cut.md
git commit -m "refactor: remove workspace agent management route"
~~~

### Task 6: Validate the rendered app and clean-cut route behavior

**Files:**
- No committed files expected.
- Evidence: screenshots saved outside the repository under /tmp.

**Interfaces:**
- Consumes the platform web app at http://localhost:3000 and the route contract from Tasks 2–5.
- Produces browser evidence for /workspace/ppid, /workspace/ppid/skills, and the removed /workspace/ppid/agent route.

- [ ] Step 1: Run python /home/faishal/.agents/skills/webapp-testing/scripts/with_server.py --help before using the helper. If the app is already running, keep it; otherwise use the repo development command without changing the requested host.

- [ ] Step 2: Exercise this flow with Playwright: summary renders without Agent card -> Skills navigation opens /workspace/ppid/skills -> old /workspace/ppid/agent is not found. Collect URL/title, DOM content, console errors/warnings, desktop screenshot, mobile screenshot, and old-route status.

- [ ] Step 3: If a rendered mismatch appears, patch the smallest responsible file, rerun the focused test, reload the browser, and recapture the affected screenshot.

- [ ] Step 4: Report changed files, commands, viewport sizes, page identity, blank/overlay check, console health, interaction proof, screenshot paths, and remaining risk.

