# Agentic Dynamic PPID Form Guidance Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the Gov Agent explain a complete, metadata-driven form with field types, rules, and active document limits when a citizen asks for help preparing an information request or objection, while keeping the conversation fully agentic.

**Architecture:** Extend the existing `compileGovAgentInstructions` prompt compiler only. It will render sorted live skill fields and operation-scoped document policies into instructions that guide the model; no UI, stream event, deterministic intent router, or business-schema change is introduced. MCP remains the source of truth for validation and submission.

**Tech Stack:** TypeScript, Vitest, existing `LiveGovAgent` metadata, Next.js platform workspace.

## Global Constraints

- Runtime behavior must remain prompt-only, metadata-driven, and agentic.
- Do not add a UI form, a form stream event, an intent classifier, an operation router, or a new deterministic conversation state machine.
- Do not hardcode PPID field names, aliases, options, MIME types, or file limits in production code.
- Field/rule content must come from `live.skills[].fields`; document content must come from the selected mutation tool's `documentPolicies` or matching `live.documentPolicies`.
- KTP/ToR must be mentioned only when the active operation policy provides those document fields; objection flows without such a policy must not inherit request documents.
- The form is guidance only. MCP validation remains authoritative, and the agent must not claim readiness or submission without tool evidence.
- No NIK, attachment bytes, or citizen values may be added to prompt fixtures, logs, telemetry, snapshots, or new persistent state.
- Follow TDD: add and run a failing test before changing production code.

---

### Task 1: Lock the dynamic form and document-policy behavior with failing tests

**Files:**
- Modify: `systems/platform/web/tests/unit/gov-agent-agent-instructions.test.ts`

**Interfaces:**
- Consumes: `compileGovAgentInstructions(live: LiveGovAgent): string` and the existing `live()` test fixture.
- Produces: failing regression tests that define the prompt contract for the implementation in Task 2.

- [ ] **Step 1: Add a failing test for agentic full-form guidance**

Add a test beside the existing field-catalog tests. Use a `LiveGovAgent` fixture with fields whose `sortOrder` is intentionally out of array order and whose metadata covers multiple field types, including `text` and `select`. Assert that the compiled prompt:

```ts
it("guides the agent to show a complete live form with type and rules", () => {
  const base = live();
  const skill = {
    ...base.skills[0]!,
    fields: [
      {
        ...base.skills[0]!.fields[1]!,
        fieldKey: "delivery_method",
        label: "Delivery Method",
        fieldType: "select" as const,
        sortOrder: 2,
        validation: { options: ["email", "post"] },
      },
      {
        ...base.skills[0]!.fields[0]!,
        fieldKey: "full_name",
        label: "Full Name",
        fieldType: "text" as const,
        sortOrder: 1,
        validation: { minLength: 2, maxLength: 100, pattern: "^[A-Za-z ]+$" },
      },
    ],
  };
  const prompt = compileGovAgentInstructions(live({ skills: [skill] }));

  expect(prompt).toMatch(/bantuan.*mengisi|membuat|mengajukan/is);
  expect(prompt).toMatch(/form lengkap|seluruh field/is);
  expect(prompt).toContain("fieldKey: full_name");
  expect(prompt).toContain("tipe: text");
  expect(prompt).toContain("min 2 karakter");
  expect(prompt).toContain("maks 100 karakter");
  expect(prompt).toContain("pola ^[A-Za-z ]+$");
  expect(prompt).toContain("fieldKey: delivery_method");
  expect(prompt).toContain("tipe: select");
  expect(prompt).toContain("pilihan: email, post");
  expect(prompt.indexOf("fieldKey: full_name")).toBeLessThan(
    prompt.indexOf("fieldKey: delivery_method"),
  );
});
```

The exact fixture labels are synthetic and contain no citizen data. The test must assert behavior, not a specific operation router or hardcoded PPID field list.

- [ ] **Step 2: Add a failing test for operation-scoped document limits**

Compile one prompt for a request skill whose mutation `runtimeName` matches a document policy, then compile a separate prompt for an objection-like skill whose mutation has a different `runtimeName` and no matching policy. Use generic document labels/keys in the test so production code cannot pass by special-casing KTP or ToR. Assert that the selected policy renders requiredness, MIME, file count, and byte limits as readable MiB values, while the no-policy prompt does not render the document requirement.

```ts
it("renders active document formats and limits only for the matching operation", () => {
  const base = live();
  const policy = {
    operation: "ppid_submit_request",
    documentFields: [{
      fieldKey: "identity_attachment",
      label: "Identity Attachment",
      required: true,
      minFiles: 1,
      maxFiles: 1,
      allowedMimeTypes: ["application/pdf", "image/png"],
      maxBytesPerFile: 5_242_880,
      maxTotalBytes: 5_242_880,
      uploadMode: "direct" as const,
      adapterPolicyRef: null,
    }],
  };
  const requestPrompt = compileGovAgentInstructions(live({
    documentPolicies: [policy],
  }));

  const objectionSkill = {
    ...base.skills[0]!,
    id: "objection-skill",
    name: "Objection Skill",
    fields: [base.skills[0]!.fields[1]!],
  };
  const objectionTool = {
    ...base.tools.find((tool) => tool.mutation)!,
    id: "objection-submit",
    name: "Objection Submit",
    runtimeName: "objection_submit",
    inputSchema: { properties: { topik: { type: "string" } } },
    documentPolicies: [],
  };
  const objectionPrompt = compileGovAgentInstructions(live({
    skills: [objectionSkill],
    tools: [objectionTool],
    documentPolicies: [policy],
  }));

  expect(requestPrompt).toMatch(/Identity Attachment.*wajib/is);
  expect(requestPrompt).toMatch(/maks.*5 MiB/is);
  expect(requestPrompt).toContain("application/pdf");
  expect(requestPrompt).toContain("image/png");
  expect(objectionPrompt).not.toContain("Identity Attachment");
  expect(objectionPrompt).not.toMatch(/maks.*5 MiB/is);
});
```

The important contract is that document metadata is not globally announced for every skill.

- [ ] **Step 3: Run the focused tests and verify RED**

Run:

```bash
npm run test --workspace @gemastik/platform-web -- tests/unit/gov-agent-agent-instructions.test.ts
```

Expected result: the existing tests may pass, but the two new tests fail because the prompt does not yet explicitly require a complete form and does not render the document size limit/scoped document section. Do not modify production code until this failure is observed.

- [ ] **Step 4: Commit the failing-test contract**

```bash
git add systems/platform/web/tests/unit/gov-agent-agent-instructions.test.ts
git commit -m "test: define dynamic PPID form guidance"
```

### Task 2: Implement metadata-driven agentic form guidance

**Files:**
- Modify: `systems/platform/web/lib/gov-agent/agent-instructions.ts`
- Test: `systems/platform/web/tests/unit/gov-agent-agent-instructions.test.ts`

**Interfaces:**
- Consumes: `LiveGovAgent.skills`, `LiveGovAgent.tools`, `OperationDocumentPolicy`, and the failing tests from Task 1.
- Produces: a compiled prompt in which each skill has complete field metadata and only its matching document policy, plus a generic byte-size formatter used by the prompt compiler.

- [ ] **Step 1: Add a generic byte-size formatter**

Add a private helper in `agent-instructions.ts`:

```ts
function formatBytes(bytes: number): string {
  const units = ["B", "KiB", "MiB", "GiB"] as const;
  let value = bytes;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  const rounded = Number(value.toFixed(2));
  return `${rounded} ${units[unitIndex]}`;
}
```

This helper must not inspect field names or operation names. It only converts policy-provided bytes to a readable unit.

- [ ] **Step 2: Make field rendering complete and stable**

Keep `describeField` as the metadata-to-text boundary, but ensure it emits the field label, `fieldKey`, `fieldType`, requiredness, and every present validation rule. Add a private sorted-field helper so the prompt follows `sortOrder` without mutating the live object:

```ts
function sortedFields(skill: LiveGovAgent["skills"][number]) {
  return [...skill.fields].sort(
    (left, right) => left.sortOrder - right.sortOrder || left.fieldKey.localeCompare(right.fieldKey),
  );
}
```

In each skill section, replace the bare “Field yang harus dikumpulkan” wording with a generic instruction that tells the model: when the citizen asks for help filling/creating/submitting that service, use contextual reasoning, show all rows as a complete form in the normal chat response, and then continue collecting or clarifying data agentically. Do not add an operation-name check, a list of PPID aliases, or a prescribed question order. Use `sortedFields(skill).map(describeField)` for the catalog.

- [ ] **Step 3: Scope document policies to the selected mutation skill**

Add a private helper that follows the same precedence already used by `skill-tools.ts`: use the mutation tool's own `documentPolicies` when non-empty; otherwise use `live.documentPolicies` whose `operation` equals that mutation tool's `runtimeName`. Deduplicate by `operation` and `fieldKey`.

Use this helper while building each skill section, not as one global list. A skill with no mutation or no matching document policy must have no document-requirement subsection. This prevents an information-request policy from being announced while the model is helping with an objection.

- [ ] **Step 4: Render policy format, file count, and maximum size**

Add a private document-description helper that reads only `LiveGovAgent["documentPolicies"]` fields:

```ts
function describeDocumentRequirement(
  document: LiveGovAgent["documentPolicies"][number]["documentFields"][number],
): string {
  const totalLimit = document.maxTotalBytes !== document.maxBytesPerFile
    ? `, maksimal total ${formatBytes(document.maxTotalBytes)}`
    : "";
  return [
    `- ${describeDocumentLabel(document)} (fieldKey: ${document.fieldKey}, ${document.required ? "wajib" : "opsional"})`,
    `  jumlah: ${document.minFiles}-${document.maxFiles} berkas; format policy: ${document.allowedMimeTypes.join(", ") || "bebas"}; maksimal ${formatBytes(document.maxBytesPerFile)} per berkas${totalLimit}`,
  ].join("\n");
}
```

Use the generated lines in the relevant skill section and retain the existing generic instruction that asks the agent to translate MIME types into understandable extensions without adding formats. Keep the actual MIME strings and byte-derived sizes in the compiled context so the model can report the active policy accurately.

- [ ] **Step 5: Run the focused tests and verify GREEN**

Run:

```bash
npm run test --workspace @gemastik/platform-web -- tests/unit/gov-agent-agent-instructions.test.ts
```

Expected result: all tests in `gov-agent-agent-instructions.test.ts` pass, including existing attachment, validator, citation, and execution-discipline assertions. If a test fails, correct the implementation while preserving the tests and the metadata-driven constraints.

- [ ] **Step 6: Review the diff for forbidden hardcoding and commit**

Run:

```bash
git diff --check
rg -n "(ktp|tor|ppid\.create|ppid\.validate|5_242_880|10_485_760|5 MiB|10 MiB)" systems/platform/web/lib/gov-agent/agent-instructions.ts
```

The second command may find existing generic text only if it is already present; the implementation must not add field-specific document constants or operation-specific branching. Confirm all production values are read from `live` metadata, then commit:

```bash
git add systems/platform/web/lib/gov-agent/agent-instructions.ts systems/platform/web/tests/unit/gov-agent-agent-instructions.test.ts
git commit -m "feat: guide agentic PPID form completion"
```

### Task 3: Run workspace verification and hand off

**Files:**
- Verify: `systems/platform/web/lib/gov-agent/agent-instructions.ts`
- Verify: `systems/platform/web/tests/unit/gov-agent-agent-instructions.test.ts`
- Verify: `docs/superpowers/specs/2026-08-11-agentic-ppid-form-guidance-design.md`

**Interfaces:**
- Consumes: the implementation committed in Task 2.
- Produces: evidence that the focused behavior and platform workspace checks pass without UI, MCP, or contract changes.

- [ ] **Step 1: Run platform lint**

```bash
npm run lint --workspace @gemastik/platform-web
```

Expected result: exit code 0 with no lint errors in the changed files.

- [ ] **Step 2: Run platform typecheck**

```bash
npm run typecheck --workspace @gemastik/platform-web
```

Expected result: exit code 0 and no type errors from the new helpers or policy access.

- [ ] **Step 3: Run the complete platform unit suite**

```bash
npm run test --workspace @gemastik/platform-web
```

Expected result: the suite passes with no new failures. Existing unrelated baseline failures, if any, must be recorded explicitly rather than hidden.

- [ ] **Step 4: Verify scope and working tree**

```bash
git diff HEAD~2 --stat
git status --short
```

Confirm the change set contains only the approved design/plan documents and the prompt compiler plus its unit tests; no UI, stream contract, MCP server, API, database, or bootstrap files were changed. Record the exact test commands and results in the final handoff.
