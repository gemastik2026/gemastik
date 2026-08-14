# Dukcapil and DPMPTSP Agentic Integration Design

## Context

The live public Gov-Agent has institution Skills and MCP tools for Dukcapil and DPMPTSP, but a browser journey currently fails before submission:

- both institution adapters send the integration credential as `Authorization`, while both APIs authenticate `X-Integration-Token`;
- institution mutation tools use the generic MCP envelope `{ payload, documents, idempotency_key }`, while the platform tries to associate a mutation with a Skill by comparing only root JSON-schema property names;
- the failed association removes the institution submit wrappers and prevents the prompt from displaying the exact service operation and document policy;
- the model can therefore mix requirements from unrelated services and cannot complete the real validation/consent/submit path.

The acceptance target is a synthetic browser journey for at least one service in each institution: live requirements, citizen data collection, MCP validation, document preparation, one consent boundary, submission, ticket receipt, and status lookup.

## Goals

1. Make Dukcapil and DPMPTSP use the same authenticated upstream contract as their APIs.
2. Give every institution service Skill an explicit, persisted capability binding to its canonical requirements, validation, submission, and status operations.
3. Compile prompts from the bound live capability so requirements and document policies cannot be borrowed from another Skill.
4. Preserve agentic behavior: the model continues to interpret natural language, collect/map fields, decide when to call tools, and recover from validation feedback. No intent classifier, fixed response, institution-specific answer branch, or literal-alias router is added.
5. Keep deterministic behavior limited to explicit capability metadata, MCP schema transport, attachment policy enforcement, idempotency, consent gates, and security checks.
6. Verify both institutions through the real browser UI with `playwright-cli`, not only unit or synthetic server tests.

## Non-goals

- Replacing the institution MCP business validators with platform-side business rules.
- Making a platform hard-coded form renderer or a deterministic conversational workflow.
- Claiming a submission or status without an actual MCP response.
- Changing PPID behavior except where shared runtime contracts require a regression-safe update.

## Design

### 1. Upstream authentication contract

`InstitutionApiClient` in both institution MCP servers sends the configured token as `X-Integration-Token`. The client keeps JSON content negotiation and idempotency headers unchanged. Unit tests intercept fetch and assert the exact header while ensuring a bearer header is not used for this upstream contract.

### 2. Explicit capability binding

Institution MCP service tools publish sanitized metadata containing the service code and operation role (`requirements`, `validation`, `submission`, or `status` where applicable). The bootstrap Skill projection stores a structured `runtimeMetadata` object with the exact discovered runtime tool names for the service:

```json
{
  "serviceCode": "birth_certificate",
  "requirementsTool": "dukcapil/dukcapil.get_requirements",
  "validationTool": "dukcapil/dukcapil.validate_birth_certificate",
  "submissionTool": "dukcapil/dukcapil.submit_birth_certificate",
  "statusTool": "dukcapil/dukcapil.get_application_status"
}
```

The runtime loader exposes this metadata on `LiveGovAgent.skills` and exposes sanitized tool capability metadata on `LiveGovAgent.tools`. `resolveSkillForOperation` matches only an explicit binding to the canonical operation; schema overlap and name-pattern inference are removed from Skill resolution. An unbound mutation remains unavailable to the submit wrapper and gatekeeper.

The structured metadata is optional for ordinary manually-authored Skills. Institution bootstrap services must have a complete binding and fail their postcondition when it is missing or points to a missing/inactive discovered tool.

### 3. Skill and prompt contract

Each bound Skill section in the system prompt includes its exact requirements, validator, submit, and status tool names and its live document policy. The instructions require the agent to:

- call the bound requirements tool before presenting requirements;
- use only the returned service requirements for the current service;
- retain citizen-provided values and call the bound validator when the draft changes;
- prepare only documents assigned to exact policy field keys;
- wait for a valid result and the platform consent gate before submitting;
- report only actual tool results.

The prompt remains a guide for an agent, not a deterministic router. Normal workflow tool choice remains `auto`.

### 4. Generic nested MCP transport

Institution submit wrappers expose the discovered root schema, including the nested `payload` object and `documents` array, while platform-managed idempotency and prepared attachments are injected after the safety gate. Review summaries unwrap `payload` so citizens see field labels and values rather than transport keys.

Attachment dispatch is schema-driven: for a root `documents` array whose item schema contains `field_key`, `filename`, `mime_type`, and `size_bytes`, prepared attachments are added as metadata entries; direct per-field document schemas continue to use the existing encoded-document path. This keeps the adapter generic and avoids institution-specific branches.

### 5. Acceptance verification

Add focused regression tests for authentication, explicit binding, prompt operation/document rendering, nested transport and attachment injection. Add durable browser acceptance coverage or an equivalent CLI script using synthetic data and valid PDF fixtures for:

- Dukcapil Akta Kelahiran;
- DPMPTSP Rekomendasi Penelitian.

Each browser run must observe the exact service requirements, successful validation request, consent/review UI, real ticket, and status response. It must also assert no browser console errors and no cross-institution document names.

## Invariants

- No generated ticket or status is accepted without a successful upstream response.
- No mutation dispatch occurs without the existing gate, validation fingerprint, idempotency key, and document policy.
- Runtime tool selection is based on live MCP discovery and explicit Skill capability metadata, never on user-text regex routing.
- Existing PPID tools and gate behavior remain covered by current tests.

