# Gov Agent Agent Skills Support Design

**Date:** 2026-08-19  
**Status:** Approved for implementation planning

## References

- [Agent Skills client implementation guide](https://agentskills.io/client-implementation/adding-skills-support)
- [Agent Skills specification](https://agentskills.io/specification)

## Problem

Gov Agent currently compiles every published Skill into the system prompt on
every turn. The compiled section contains the Skill name, description, full
instructions, form fields, runtime capability bindings, and document policy.
That behavior does not implement the three progressive-disclosure tiers from
the Agent Skills client guide:

1. catalog metadata at session start;
2. full instructions only when a Skill is activated;
3. bundled resources only when individually required.

The runtime also has no dedicated Skill activation or resource-reading tool,
does not deduplicate activations, and does not preserve activated Skill
instructions across normal conversation turns. Only user and assistant text
is persisted as conversation history, so a tool result containing Skill
instructions would otherwise disappear on the next turn.

The package importer has separate compatibility gaps. It requires
`agents/openai.yaml` even though the Agent Skills specification requires only
`SKILL.md`, limits instruction bodies to 6,000 characters, uses a 1,000
character description limit instead of 1,024, and rejects cosmetic metadata
problems that a client should normally diagnose and tolerate.

## Goals

- Implement all three progressive-disclosure tiers for published Gov Agent
  Skills.
- Preserve model-driven Skill selection without a deterministic intent router.
- Support explicit user activation through `$skill-name` and `/skill-name`.
- Keep activated instructions effective across turns without repeatedly
  injecting the same revision.
- Read bundled text and supported image resources on demand from the immutable
  published revision.
- Revoke runtime access when a Skill is unpublished, archived, or moves out of
  the caller's scope.
- Accept standard cross-client packages that contain only `SKILL.md`.
- Parse imported Skill metadata leniently where safe while retaining strict
  archive, path, checksum, size, and scope boundaries.
- Preserve all existing Gov Agent MCP, attachment, validation, approval, and
  privacy guarantees.
- Provide auditable end-to-end browser evidence using `playwright-cli`.

## Non-goals

- Executing bundled Skill scripts.
- Automatically granting tools or bypassing approval from `allowed-tools`.
- Adding subagent execution for Skills.
- Discovering packages from a public marketplace or arbitrary URL.
- Scanning a user's local filesystem from the cloud-hosted Gov Agent.
- Adding Skill autocomplete or other new chat UI in this change.
- Replacing the existing Skill Studio authoring workflow.
- Rewriting unrelated Gov Agent tool-selection or conversation behavior.

## Design principles

1. **Metadata is cheap; instructions and resources are lazy.** The base prompt
   contains only a compact catalog of usable Skills.
2. **The model chooses relevance.** The platform exposes an activation
   mechanism but does not implement keyword or intent routing.
3. **Explicit user choice is deterministic.** A leading exact Skill mention is
   activated by the harness before the model runs.
4. **Published scope is authoritative.** Persisted activation is not a way to
   retain access to a withdrawn Skill.
5. **Activation does not expand authority.** Skill text cannot grant tools,
   execute scripts, bypass confirmation, or cross owner boundaries.
6. **Package compatibility does not weaken file security.** Leniency applies
   to metadata parsing, not archive extraction or resource access.

## Architecture

### 1. Runtime Skill registry

A new server-only Gov Agent Skill registry is built from the published live
configuration for each turn. A catalog entry contains:

```ts
type RuntimeSkillCatalogEntry = {
  skillId: string;
  name: string;
  description: string;
  ownerScope: "platform" | "institution";
  institutionId: string | null;
  revisionId: string;
  instructions: string;
  compatibility: string | null;
  resources: RuntimeSkillResource[];
  runtimeMetadata?: SkillRuntimeMetadata;
  fields: LiveSkillField[];
};

type RuntimeSkillResource = {
  path: string;
  mimeType: string;
  byteSize: number;
  checksum: string;
  isText: boolean;
};
```

Storage keys and object bytes remain private repository data and are never
placed in a prompt, tool schema, model-visible manifest, log, or public API.
Resource reads resolve a catalog identity through the repository, re-check
scope, and then download the immutable revision object.

The registry excludes Skills that are unpublished, archived, reserved for a
system role, outside the active runtime scope, missing a usable description,
or incompatible with the Gov Agent instruction-size boundary. Excluded Skills
are absent from both the catalog and activation tool enum.

### 2. Collision handling

The registry is keyed by the frontmatter `name`. Name collisions use this
stable precedence:

1. institution-owned Skill before platform-owned Skill;
2. lower configured `sort_order` within the same owner scope;
3. lexicographically lower Skill UUID as the final tie-breaker.

Every shadowed entry produces a diagnostic containing only IDs, scopes, name,
and winning revision. The diagnostic never contains instruction or resource
content. This precedence is deterministic and lets the more specific
institution configuration override the platform default.

### 3. Tier 1: compact catalog disclosure

When at least one Skill is usable, the base instructions include a compact,
structured catalog:

```xml
<available_skills>
  <skill>
    <name>permohonan-informasi</name>
    <description>...</description>
  </skill>
</available_skills>
```

The surrounding behavioral instruction tells the model to call
`activate_skill` when the task matches a description and to read referenced
resources only as needed. The catalog does not contain:

- the Skill body;
- fields or validation rules;
- MCP bindings;
- document policy;
- resource paths or content.

If there are no usable Skills, the catalog section is omitted and neither
Skill tool is registered. An empty catalog or unusable enum must not be sent to
the model.

Global Gov Agent safety, provenance, attachment, and tool-execution sections
remain in the base prompt. Existing per-Skill field, capability, and document
sections move out of the catalog into activated content.

### 4. Tier 2: dedicated activation

The Agent receives an `activate_skill` tool only when the registry is nonempty.
Its `name` parameter is a dynamically constructed enum of valid catalog names.
The model cannot request an arbitrary or hallucinated Skill name.

The tool returns the body-only instructions in a structured wrapper:

```xml
<skill_content name="permohonan-informasi"
               skill_id="..."
               revision_id="...">
  ...SKILL.md body...

  <runtime_capabilities>
    ...live fields, MCP bindings, and document policy for this Skill...
  </runtime_capabilities>

  <skill_resources>
    <file path="references/alur-layanan.md"
          mime_type="text/markdown"
          byte_size="..." />
  </skill_resources>

  Skill root: skill://SKILL_ID@REVISION_ID/
  Resolve relative paths against this root and use read_skill_resource.
</skill_content>
```

The frontmatter is not repeated because its relevant metadata was parsed at
discovery. `compatibility`, when present, is included in the wrapper. The
resource manifest lists metadata only and excludes `SKILL.md`; it does not
eagerly read any bundled resource.

Calling `activate_skill` updates an in-memory activation-state reference owned
by the turn runner. A repeated call for the same Skill and revision returns a
small `already_active` result instead of duplicating the body. The first call
still returns the complete wrapper so the current model run immediately
receives the instructions.

### 5. Explicit user activation

Before constructing the Agent, the turn runner checks only the first
non-whitespace token of a message. If that token is exactly `$skill-name` or
`/skill-name` and its canonical name exists in the current registry, the Skill
is activated before the model run. The original citizen message is retained
for persistence and model input.

Unknown mentions and noncanonical cross-client names remain ordinary text.
They do not produce a new public error state. Noncanonical names can still be
selected through model-driven activation because they are present in the tool
enum.

Explicit activation and model-driven activation share the same state and
deduplication path.

### 6. Activated instructions across turns

Activation state is stored separately from mutation approval state:

```ts
type SkillActivationState = {
  schemaVersion: 1;
  activations: Array<{
    skillId: string;
    revisionId: string;
    activatedAtVersion: number;
  }>;
};
```

The state contains no Skill body, resource content, storage key, or citizen
data. The runtime caps it at 32 unique Skill IDs per conversation.

At the start of every later turn, persisted IDs are reconciled with the live
registry:

- a still-published Skill remains active;
- a newly published revision replaces the prior revision automatically;
- an unpublished, archived, inaccessible, or missing Skill is removed;
- duplicate records collapse to one current entry.

The prompt compiler appends structured wrappers for reconciled active Skills
after the compact catalog and before the final global tool-execution discipline
section. This protects Skill instructions from the existing history projection,
which stores only user and assistant messages, and keeps the instructions
effective even after old conversation content is truncated.

Activation-state updates are committed atomically with the conversation
boundary and snapshot version. Retries and optimistic version conflicts cannot
persist a partial activation.

### 7. Tier 3: on-demand resource reads

`read_skill_resource` is registered when at least one usable catalog Skill has
a resource. The tool set is fixed when an Agent run starts, so registering it
only for Skills that were active before the run would prevent a model from
activating a Skill and reading its resource in that same run. Its parameters
are:

```ts
{
  skill: <enum of usable catalog Skill names that own resources>;
  path: string;
  offset?: number; // UTF-16 code-unit offset for text, default 0
  limit?: number;  // 1..32,768 code units, default 16,384
}
```

The tool performs all checks server-side:

1. resolve the Skill through the current active registry;
2. require the exact revision and owner scope;
3. normalize the relative path and reject absolute paths, empty segments,
   backslashes, NUL, `.` and `..` traversal;
4. require an exact manifest match;
5. download from the repository and verify byte size plus SHA-256 checksum;
6. validate the declared resource type before producing model content.

Text resources return a bounded slice with `offset`, `nextOffset`, `end`, and
the verified text. The complete object is verified before slicing. A later
call can continue from `nextOffset`. Text scripts are readable as source but
are never executed.

JPEG, PNG, and WebP resources up to 10 MiB may be returned as image content.
Other binary files return verified metadata and an `unsupported_binary`
status, never base64 content. SVG is treated as bounded UTF-8 text, not active
browser content.

The model cannot read a resource from a merely available but inactive Skill:
execution checks the mutable activation-state reference after tool argument
validation. The catalog enum is rebuilt for each turn, so a withdrawn Skill is
inaccessible on the next turn even if an old activation record exists.

## Package parsing and import compatibility

### 1. Canonical and compatibility modes

Skill parsing is split into two explicit modes:

- **canonical mode** is used by platform-authored or edited packages. It
  enforces the Agent Skills naming constraints and produces canonical output;
- **compatibility mode** is used by imports and runtime discovery. It preserves
  loadable cross-client packages and emits diagnostics for cosmetic problems.

Both modes require a UTF-8 `SKILL.md` with YAML frontmatter and a nonempty
`description`. Completely unparseable YAML remains invalid.

Compatibility parsing retries once for the common unquoted-colon scalar case.
The recovery is deliberately narrow: only a top-level scalar line whose first
colon separates a known key and whose remaining value is otherwise plain text
is converted to a YAML block scalar. Structural YAML, collections, duplicate
keys, and ambiguous indentation are never rewritten. A recovered document
gets a `FRONTMATTER_RECOVERED` warning.

### 2. Standard files and metadata

`SKILL.md` is the only required package file. `agents/openai.yaml` is optional
and is validated when present. Its absence does not create an error or warning.

Known frontmatter includes:

- `name` and `description`;
- `license`;
- `compatibility`;
- `metadata`;
- `allowed-tools`.

Unknown fields are preserved with a compatibility warning. `allowed-tools` is
stored and may be shown diagnostically, but Gov Agent never turns it into tool
permission or approval bypass.

Canonical mode enforces a 1-500 character `compatibility` string, a
string-to-string `metadata` map, and a string value for `allowed-tools`.
Compatibility mode retains parseable values that do not meet those optional
field shapes, emits a field-specific warning, and ignores them for runtime
decisions. Optional metadata can never make an otherwise unavailable Skill
executable or visible.

The description limit becomes 1,024 characters in application validation and
the database constraint. Canonical names remain limited to 64 lowercase
alphanumeric/hyphen characters. Compatibility mode may retain a safe nonempty
name up to the database's 120-character boundary and warns on noncanonical
characters, length, consecutive hyphens, or directory mismatch.

A compatibility-only name that cannot be represented by the explicit mention
syntax remains model-activatable but cannot be activated with `$name` or
`/name`.

### 3. Instruction-size policy

The existing 6,000-character body limit is removed. Package validation emits a
`SKILL_BODY_RECOMMENDED_LIMIT` warning when the body exceeds either 500 lines
or 20,000 characters, approximating the specification's recommendation to
keep activated instructions below roughly 5,000 tokens.

Standard packages remain storable under the existing authenticated package
file limits. Gov Agent has a separate 64 KiB UTF-8 instruction-body limit.
A published Skill above that limit is excluded from the runtime catalog and
receives a visible `SKILL_INSTRUCTIONS_TOO_LARGE_FOR_RUNTIME` diagnostic. This
prevents the catalog from advertising a Skill that the current model context
cannot safely activate.

### 4. Security validation remains strict

The following remain fatal in both modes:

- missing, duplicate, binary, or non-UTF-8 `SKILL.md`;
- archive traversal, absolute paths, drive prefixes, NUL, empty path segments,
  excessive path depth, and case-folded duplicate paths;
- file-count, individual-file, archive, and expanded-size limits;
- unauthenticated binary origins;
- stored byte-size or checksum mismatch;
- missing or empty description;
- YAML that remains unparseable after the narrow recovery attempt.

Imported bytes and original text are preserved. Canonical serialization occurs
only after a user edits and saves the package through the platform editor.

## Data flow

```text
published Skill rows + active immutable revisions
  -> compatibility parse + runtime diagnostics
  -> scope filtering + deterministic collision resolution
  -> compact <available_skills> catalog
  -> explicit mention OR model calls activate_skill
  -> structured Skill body + live capability metadata + resource manifest
  -> activation state updated in memory
  -> optional read_skill_resource for one verified resource
  -> conversation boundary atomically persists activation state
  -> next turn reconciles IDs with current publication/revision
  -> active wrappers re-enter protected system instructions
```

## Persistence and migration

Add a nullable-then-backfilled `skill_state jsonb` column to
`agent_workflow_snapshots`, with the version-one empty object as the final
non-null default:

```json
{"schemaVersion":1,"activations":[]}
```

The migration also changes the `skills.description` length constraint from
1,000 to 1,024 characters. Generated Supabase types are updated in the same
change.

Repository read and commit methods carry `SkillActivationState` alongside
`gateState` and `runState`. The existing
`commit_agent_workflow_boundary` database function is extended with
`p_skill_state` and continues to insert messages (including attachment IDs),
upsert all snapshot state, update the conversation version, and append the
event in one transaction. `commitBoundary` uses that RPC rather than its
current multi-statement persistence path. A version conflict therefore rolls
back messages, activation state, and the version together.

The snapshot fallback used for pre-cutover column names may read an empty
activation state but cannot commit new activations. Deployment therefore
requires the additive migration and new RPC signature before enabling runtime
activation in production.

No Skill body or resource is copied into the conversation database.

## Component responsibilities

### Skill package layer

- `lib/skills/skill-md.ts`: canonical and compatibility parsing, diagnostic
  production, serialization behavior.
- `lib/skills/schema.ts`: specification-aligned limits and distinct canonical
  versus compatibility metadata schemas.
- `lib/skills/validator.ts`: optional OpenAI metadata, advisory body warnings,
  and unchanged hard security validation.
- `lib/skills/import.ts` and archive helpers: retain source directory context
  for name-mismatch diagnostics and preserve original bytes.
- Skill management UI/actions: surface compatibility and runtime-exclusion
  diagnostics without blocking safe imports.

### Gov Agent runtime layer

- New `lib/gov-agent/skill-runtime.ts`: registry construction, collision
  resolution, active-state reconciliation, wrapper formatting, explicit
  mention parsing, manifest validation, and resource read policy.
- `lib/gov-agent/live-agent.ts`: load revision resource metadata without
  loading resource bytes into the prompt.
- `lib/gov-agent/agent-instructions.ts`: compact catalog plus already-active
  wrappers; remove eager per-Skill bodies from Tier 1.
- `lib/gov-agent/agent-factory.ts`: register and implement the two dynamic Skill
  tools and expose activation changes through turn control.
- `lib/gov-agent/turn-runner.ts`: reconcile state, perform explicit activation,
  preserve current-turn activation, and return updated state in the boundary.
- `lib/gov-agent/service.ts`, `repository.ts`, and contracts: load activation
  state and commit it through the extended atomic boundary RPC.
- Runtime cache invalidation continues to follow published Skill revision
  changes.

## Error handling

Resource and activation failures use bounded internal codes and safe
model-facing messages:

| Code | Behavior |
| --- | --- |
| `SKILL_NOT_AVAILABLE` | Do not reveal whether a hidden or withdrawn Skill exists. |
| `SKILL_NOT_ACTIVE` | Ask the model to activate a catalog Skill first. |
| `SKILL_RESOURCE_NOT_FOUND` | Return no near-match paths or storage details. |
| `SKILL_RESOURCE_PATH_INVALID` | Fail closed before repository access. |
| `SKILL_RESOURCE_TOO_LARGE` | Return size metadata and no bytes. |
| `SKILL_RESOURCE_UNSUPPORTED` | Return verified metadata only. |
| `SKILL_RESOURCE_INTEGRITY_FAILED` | Emit an internal diagnostic and no content. |
| `SKILL_STORAGE_UNAVAILABLE` | Keep activation state and allow a later retry. |

Collision, parse, runtime-exclusion, activation, and resource telemetry records
only Skill ID, revision ID, owner scope, requested path, byte size, outcome,
and error code. It never records Skill content, resource content, credentials,
tool arguments containing citizen data, or conversation text.

## Testing strategy

### Unit tests

- Canonical parsing accepts and serializes specification-valid frontmatter.
- Compatibility parsing recovers the allowed unquoted-colon form and rejects
  ambiguous or structural corruption.
- A package containing only `SKILL.md` validates and imports.
- `agents/openai.yaml`, when present, is still validated.
- Description 1,024, compatibility metadata, `allowed-tools`, advisory body
  limits, and runtime body exclusion are covered at their boundaries.
- Archive traversal, duplicate paths, checksum mismatch, size limits, and
  unauthenticated binary origins remain rejected.
- The Tier 1 prompt contains names and descriptions but not Skill bodies,
  fields, MCP bindings, document policy, or resource paths.
- Registry collision precedence is deterministic.
- `activate_skill` uses a valid-name enum, returns the structured wrapper, and
  deduplicates the same revision.
- Explicit mentions activate only an exact leading canonical token.
- Active-state reconciliation handles current, revised, withdrawn, duplicate,
  and over-limit Skills.
- Resource reads enforce active Skill, exact revision, scope, path,
  integrity, text cursor, image allowlist, and binary metadata behavior.

### Integration and scripted-model tests

- Snapshot reads default missing legacy state to the version-one empty state.
- Activation state commits atomically with the conversation version.
- A version conflict does not leave an activation behind.
- A relevant scripted-model turn calls `activate_skill` before using a unique
  instruction sentinel.
- An irrelevant turn does not activate or receive the sentinel.
- A resource-dependent turn calls `read_skill_resource` and can only answer
  from the returned reference sentinel.
- A later turn retains active instructions without another full activation
  result.
- Revision replacement and unpublish take effect on the next turn.
- Existing MCP submission, attachment preparation, validation retry, status
  lookup, approval interruption, and NIK redaction tests remain green.

### End-to-end browser acceptance with `playwright-cli`

Create
`tests/e2e/specs/gov-agent-skill-progressive-disclosure.plan.md` before
generating tests. Each scenario identifies its seed, user-level steps,
observable expectations, and independent test file.

Create
`tests/e2e/gov-agent-skill-progressive-disclosure.seed.spec.ts` using the
existing Gov Agent setup fixture, then run it through:

```bash
PLAYWRIGHT_HTML_OPEN=never npx playwright test tests/e2e/gov-agent-skill-progressive-disclosure.seed.spec.ts --debug=cli
playwright-cli attach <session-name printed by the runner>
```

Explore and generate each scenario through the attached test session rather
than opening the application URL directly. Use fresh seeded state for every
scenario. The browser acceptance matrix is:

1. import and publish a standard package containing only `SKILL.md`;
2. a relevant citizen request visibly completes after an `activate_skill`
   stream event, then uses the Skill's unique behavior;
3. an irrelevant request produces no activation event and no Skill sentinel;
4. leading `$skill-name` activates explicitly and remains effective after a
   later message and page reload;
5. a reference-only sentinel appears only after a `read_skill_resource` stream
   event;
6. repeating the same task does not produce a second full activation for the
   same revision;
7. publishing a new revision changes behavior on the next turn;
8. unpublishing the Skill removes activation and resource access on the next
   turn;
9. traversal and cross-Skill resource attempts fail without exposing content
   or storage details;
10. the existing MCP submission, attachment, and approval browser journey
    still completes.

Assertions use citizen-visible UI and the browser-observed NDJSON/network
stream. Reading implementation memory, the system prompt, or object storage is
not accepted as end-to-end evidence.

During exploration and failure diagnosis, collect:

- named YAML snapshots for the relevant UI states;
- request inspection for activation and resource tool-status events;
- browser console output proving no unexpected errors;
- a Playwright trace for the primary activation/resource journey and for any
  investigated failure.

Store curated evidence under
`docs/superpowers/evidence/2026-08-19-gov-agent-agent-skills-support/` with a
README mapping each artifact to its scenario. Generated Playwright tests are
then run non-interactively, individually and as part of the Gov Agent E2E
suite. All journeys use synthetic citizen data. Before committing evidence,
sanitize request exports and traces so cookies, authorization headers,
credentials, NIKs, and uploaded document contents are absent. Close every CLI
session and background debug process after each scenario.

### Final verification

Run, in order:

1. focused parser and Gov Agent Skill unit tests;
2. focused repository and turn-runner integration tests;
3. full typecheck and lint;
4. the full unit/integration suite;
5. generated Gov Agent Skill Playwright tests;
6. existing Gov Agent Playwright regression tests;
7. the `playwright-cli` evidence journey against the final build.

No completion claim is made unless each applicable command exits successfully
and the browser evidence matches this specification.

## Acceptance criteria

- Initial Gov Agent instructions disclose only Skill names and descriptions.
- Full instructions appear only after model-driven or explicit activation.
- Bundled resource content appears only after an explicit resource read.
- Activation is deduplicated and durable across turns and history compaction.
- Revised or withdrawn Skills are reconciled on the next turn.
- Empty catalogs register no Skill tools.
- Standard `SKILL.md`-only packages import successfully.
- Compatibility warnings do not weaken archive or resource security.
- `allowed-tools` cannot grant runtime authority.
- Existing government-service safety gates remain unchanged.
- Browser evidence demonstrates relevant, irrelevant, explicit, persistent,
  resource, revision, revocation, denial, and regression paths.

## Rollout

1. Apply the additive database migration and regenerate database types.
2. Deploy parser/import compatibility while retaining the current runtime.
3. Deploy the registry, state persistence, and progressive-disclosure tools
   together so no activation result can be lost between turns.
4. Invalidate Gov Agent runtime caches after deployment.
5. Run focused tests and the `playwright-cli` acceptance matrix.
6. Monitor parse exclusions, collisions, activation rates, resource failures,
   and context size without collecting content.

Rollback redeploys the previous runtime, which restores eager compilation
temporarily; the additive `skill_state` column, RPC parameter, and expanded
description constraint can remain in place. Rollback does not delete
activation records or Skill package data.
