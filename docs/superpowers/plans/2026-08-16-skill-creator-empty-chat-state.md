# Skill Creator Empty Chat State Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Make the Skill Creator show only its instructional empty state before the first real chat message, then show the chat and subsequent AI activity cards while hiding bootstrap-only UI.

**Architecture:** Keep session startup and its `waiting_admin` state unchanged at the protocol level, but stop emitting the synthetic opening `admin_question` from the empty handshake. In the activity stream, treat the bootstrap-only `session_started` and `operation_completed` events as internal and derive empty-state visibility from the filtered, user-visible timeline. Existing transcript and activity event rendering remains unchanged after the first user message.

**Tech Stack:** Next.js/React 19, TypeScript, Vitest, Testing Library, Zod event contracts.

## Global Constraints

- The empty state copy remains exactly `Mulai dengan memberikan arahan di bawah. AI akan menunjukkan setiap aktivitas di sini.`
- The handshake leaves the creator waiting for administrator input without invoking the provider.
- The `session_started` and `operation_completed` events remain part of the event protocol and reducer state, but are not rendered as cards.
- AI replies and business-relevant activity cards remain visible in timeline order after a real transcript entry exists.
- No event contract or persistence schema changes.
- Follow red-green-refactor: each behavior change starts with a failing test.

---

### Task 1: Remove the synthetic opening message from the empty handshake

**Files:**
- Modify: `systems/platform/web/tests/unit/skill-creator-runner.test.ts:226-237`
- Modify: `systems/platform/web/lib/skill-creator/runner.ts:267-284`

**Interfaces:**
- Consumes: `runCreatorAgent(input: RunCreatorAgentInput)` and the existing empty request fixture with `boundaryInstruction: null`.
- Produces: The same `session_started` and `operation_completed` handshake, with no `admin_question` event and result `{ status: "waiting_admin", continue: false }`.

- [ ] **Step 1: Change the runner regression assertion to the desired behavior**

In the existing `it("parks an empty handshake without invoking the provider or changing the workspace", ...)` test, replace the synthetic-question assertion with:

```ts
expect(events.some((event) => event.type === "session_started")).toBe(true);
expect(events.some((event) => event.type === "admin_question")).toBe(false);
```

- [ ] **Step 2: Run the focused test and verify it fails for the expected reason**

Run:

```bash
cd systems/platform/web && npx vitest run tests/unit/skill-creator-runner.test.ts -t "parks an empty handshake"
```

Expected: FAIL because the current runner still emits `admin_question`.

- [ ] **Step 3: Remove only the synthetic event emission**

In the `request.boundaryInstruction === null` branch, keep the `session_started` emission and `return yield* finish("waiting_admin", false);`, but delete the `yield emit({ type: "admin_question", ... })` block. Do not alter the generic `admin_question` tool/event path used for real AI questions.

- [ ] **Step 4: Run the focused test and verify it passes**

Run the same Vitest command. Expected: PASS, with the provider still not invoked and the result still waiting for admin input.

- [ ] **Step 5: Commit the handshake change**

```bash
git add systems/platform/web/tests/unit/skill-creator-runner.test.ts systems/platform/web/lib/skill-creator/runner.ts
git commit -m "fix: hide synthetic creator opening message"
```

### Task 2: Hide bootstrap activity and render the empty state only before chat

**Files:**
- Create: `systems/platform/web/tests/components/skill-creator-activity-stream.test.tsx`
- Modify: `systems/platform/web/components/skill-creator/activity-stream.tsx:24-88`

**Interfaces:**
- Consumes: `ActivityStream` props (`transcript`, `events`, `timeline`, and existing callbacks).
- Produces: A stream whose visible timeline excludes event entries whose event payload has `type: "session_started"` or `type: "operation_completed"`; the empty state is rendered when that filtered timeline is empty.

- [ ] **Step 1: Add component tests for the empty and non-empty states**

Create a focused Testing Library test file with minimal valid fixtures. Cover these behaviors:

```tsx
it("shows only the empty instruction when the timeline contains only the session handshake", () => {
  render(<ActivityStream {...props({
    events: [sessionStartedEvent],
    timeline: [{ kind: "event", id: sessionStartedEvent.eventId }],
  })} />);

  expect(screen.getByText("Mulai dengan memberikan arahan di bawah. AI akan menunjukkan setiap aktivitas di sini.")).toBeInTheDocument();
  expect(screen.queryByText("Workflow Creator aktif")).not.toBeInTheDocument();
});

it("hides the empty instruction after a real transcript entry and keeps activity cards", () => {
  render(<ActivityStream {...props({
    transcript: [adminTranscript],
    events: [sessionStartedEvent, activityCompletedEvent],
    timeline: [
      { kind: "event", id: sessionStartedEvent.eventId },
      { kind: "transcript", id: adminTranscript.id },
      { kind: "event", id: activityCompletedEvent.eventId },
    ],
  })} />);

  expect(screen.queryByText("Mulai dengan memberikan arahan di bawah. AI akan menunjukkan setiap aktivitas di sini.")).not.toBeInTheDocument();
  expect(screen.getByText("Anda")).toBeInTheDocument();
  expect(screen.getByText("Validasi")).toBeInTheDocument();
});
```

Use no network mocks; callbacks can be `vi.fn()` and the fixtures should satisfy the existing `CreatorEventEnvelope`/`CreatorTranscriptItem` types.

- [ ] **Step 2: Run the new component tests and verify they fail**

Run:

```bash
cd systems/platform/web && npx vitest run tests/components/skill-creator-activity-stream.test.tsx
```

Expected: FAIL because the current stream renders the handshake card and bases empty-state visibility on the raw timeline.

- [ ] **Step 3: Filter internal handshake entries before rendering**

In `ActivityStream`, build `eventById` first, then derive:

```ts
const visibleTimeline = timeline.filter((entry) => {
  if (entry.kind !== "event") return true;
  const eventType = eventById.get(entry.id)?.type;
  return eventType !== "session_started" && eventType !== "operation_completed";
});
```

Use `visibleTimeline` for `lastTranscriptId`, the `.map(...)` render loop, and the empty-state condition. Keep `events` and `timeline` props unchanged for callers and leave all non-handshake events untouched.

- [ ] **Step 4: Run the new component tests and verify they pass**

Run the same Vitest command. Expected: PASS; the first test has only the empty instruction, and the second retains the user transcript and activity card.

- [ ] **Step 5: Commit the activity-stream change**

```bash
git add systems/platform/web/tests/components/skill-creator-activity-stream.test.tsx systems/platform/web/components/skill-creator/activity-stream.tsx
git commit -m "fix: show creator empty state before chat"
```

### Task 3: Verify the integrated behavior and regression surface

**Files:**
- No new production files.
- Review: `systems/platform/web/components/skill-creator/activity-stream.tsx`, `systems/platform/web/lib/skill-creator/runner.ts`, and their focused tests.

**Interfaces:**
- Consumes: The two committed behavior changes from Tasks 1–2.
- Produces: Evidence that the focused tests, type checking, linting, and the relevant skill-creator component/unit suites pass.

- [ ] **Step 1: Run focused runner and stream tests together**

```bash
cd systems/platform/web && npx vitest run tests/unit/skill-creator-runner.test.ts -t "parks an empty handshake" tests/components/skill-creator-activity-stream.test.tsx
```

Expected: PASS with zero failures.

- [ ] **Step 2: Run the related reducer and workspace component tests**

```bash
cd systems/platform/web && npx vitest run tests/components/skill-creator-reducer.test.ts tests/components/skill-creator-workspace.test.tsx tests/components/skill-creator-accessibility.test.tsx
```

Expected: PASS with zero failures and no accessibility regressions.

- [ ] **Step 3: Run type checking and linting**

```bash
cd systems/platform/web && npm run typecheck && npm run lint
```

Expected: both commands exit with status 0.

- [ ] **Step 4: Inspect the final diff and status**

```bash
git diff HEAD~2..HEAD --check
git status --short
```

Expected: no whitespace errors and only the intended commits/files are present.
