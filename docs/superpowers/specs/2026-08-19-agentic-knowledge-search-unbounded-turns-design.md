# Agentic Knowledge Search and Unbounded Agent Turns Design

**Date:** 2026-08-19

## Context

The Gov-Agent currently exposes `knowledge_search` as an SDK tool, but a
platform-owned regex classifier decides that selected citizen messages are
information requests. The turn runner passes that decision into the agent
factory, which injects turn-specific instructions and forces
`toolChoice: "knowledge_search"`. This makes tool selection deterministic even
though the rest of the conversation is intended to remain agentic.

An empty knowledge result also returns a fallback prompt that tells the model
not to call `knowledge_search` again during the turn. Independently, the first
SDK run for each citizen turn is capped at ten model turns. Together these
mechanisms prevent the agent from judging whether a reformulated search query
could find better official evidence.

The desired behavior is that the model owns knowledge-tool selection, query
formulation, retry decisions, and stopping. Deterministic code continues to own
security, authorization, validation, consent, and mutation boundaries.

## Goals

- Keep `knowledge_search` available as an institution-scoped source of official
  evidence while leaving every call decision to the model.
- Remove text-pattern classification, forced tool selection, and turn-specific
  knowledge routing from the platform.
- Let an empty search result report only that official evidence was not found,
  so the agent can decide whether a materially different query is worthwhile.
- Remove the SDK agent-turn limit for initial and resumed runs.
- Preserve grounded answers, citations, cancellation, dependency error
  handling, and deterministic mutation safety gates.
- Verify the completed behavior through automated tests followed by a real
  browser journey using the `playwright-cli` skill.

## Non-goals

- Removing `knowledge_search` or allowing unsupported official claims from
  model knowledge.
- Adding a deterministic query rewriter, retry counter, intent classifier, or
  fallback response generator.
- Making search retries automatic outside the agent loop.
- Removing request cancellation, user disconnect handling, dependency
  timeouts, MCP allow-lists, schema validation, consent, review, confirmation,
  idempotency, or mutation authorization.
- Changing attachment precedence. Questions about available attachments still
  use the existing attachment-routing instructions and tools.
- Changing model temperature or enabling parallel tool calls.

## Chosen Approach

Use the existing general Gov-Agent loop for every citizen message. The agent
always receives the same tool catalog and uses `toolChoice: "auto"`. Shared
instructions tell it which sources are authoritative and how to handle an
unsupported result, but platform code does not infer intent or select a tool.

When `knowledge_search` has no evidence, return a short model-facing status
rather than a fallback prompt. The agent may reformulate the query and call the
tool again, or stop and explain that the available official sources do not
support an answer. No platform-owned code chooses between those outcomes.

The alternatives were rejected as follows:

- A soft regex hint still classifies citizen intent outside the agent and keeps
  two competing routing authorities.
- A structured result envelope would require a broader tool-output contract
  migration without adding necessary information beyond the no-evidence
  status.
- A deterministic query rewriter would merely move the non-agentic behavior
  from tool selection to retry selection.

## Architecture and Data Flow

### Agent-owned tool selection

Remove the knowledge intent patterns and `shouldForceKnowledgeSearch` from the
agent factory. The turn runner no longer calculates `routeToKnowledge`, and the
factory no longer accepts `forceKnowledgeSearch`.

The agent factory builds one instruction set for all turns. It does not append
a forced knowledge section, and its model settings always use
`toolChoice: "auto"`. The existing `knowledge_search` description and shared
grounding guidance remain available to the model.

The resulting informational flow is:

1. The citizen sends an ordinary message.
2. The model evaluates the message, conversation, attachments, Skills, and
   available tools.
3. If official institutional evidence is needed, the model chooses
   `knowledge_search` and supplies its own query.
4. The tool returns evidence and citations, a no-evidence status, or a
   dependency failure.
5. The model decides whether to answer, use another appropriate tool, retry
   with a materially different query, ask the citizen for clarification, or
   disclose that evidence is unavailable.

No keyword list, punctuation rule, or imperative/workflow exception participates
in this decision.

### No-evidence result

Replace `NO_EVIDENCE_FALLBACK_PROMPT` with a neutral status whose semantic
meaning and exact model-facing text is:

```text
Bukti dari sumber resmi belum ditemukan untuk query ini.
```

The status must not:

- prohibit another `knowledge_search` call;
- prescribe a fixed citizen-facing response;
- claim that the requested information does not exist; or
- mention internal infrastructure in a citizen-facing answer.

The tool records an empty knowledge result and treats `RETRIEVAL_EMPTY` as a
successful search with no evidence, as it does today. It emits no dependency
error in that case. Actual retrieval or model-plane failures remain failures
and must not be presented as an empty result.

Shared instructions continue to prohibit unsupported facts. They tell the
agent that after a no-evidence result it may try a materially different query
when that is likely to improve retrieval. If no useful reformulation exists,
the agent responds naturally and transparently without inventing names, dates,
numbers, policies, or other official details.

### Unbounded SDK turns

Remove `MAX_TURNS_PER_CITIZEN_TURN`. Every SDK `run` invocation in the Gov-Agent
turn runner passes `maxTurns: null`, including:

- the initial string or structured-input run;
- validation-repair continuations;
- approved or rejected interruption continuations; and
- restored `RunState` continuations.

Omitting `maxTurns` is insufficient because the SDK default is ten turns;
`null` explicitly disables the limit. The same request `AbortSignal` is passed
to SDK runs so cancellation remains the external lifecycle boundary for an
otherwise unbounded reasoning loop. Existing tool-level signals and dependency
timeouts remain intact.

Max-turn-specific error translation and evaluator terminology are removed or
renamed when no other error uses them. Model refusal remains a separate
technical outcome and must not be conflated with a step limit.

### Boundaries that remain deterministic

Agentic tool selection does not delegate trust decisions to the model. The
following remain code-enforced:

- institution and owner scoping;
- MCP and platform tool allow-lists;
- input schemas and attachment policies;
- consent, review, confirmation, and validation gates;
- idempotency and mutation dispatch authorization;
- citation safety and public result projections; and
- cancellation and dependency failure classification.

## Error Handling

- An empty retrieval result is a successful `knowledge_search` call with a
  no-evidence status, not `OLLAMA_UNAVAILABLE` or `INTERNAL_ERROR`.
- A failed dependency remains retryable infrastructure failure. The agent must
  not reinterpret it as absence of evidence.
- Repeated empty searches remain valid agent actions. Platform code does not
  count them or terminate the loop.
- Request abort or disconnect stops the SDK run and in-flight tool work.
- Model refusal remains handled by the existing safe technical path unless a
  separate product design changes it.
- Mutation gates remain capable of pausing and resuming an unbounded run
  without restoring a hidden numeric turn cap.

## Testing and Acceptance

### Automated tests

Update unit tests to prove that:

- information questions, workflow requests, status requests, greetings, and
  punctuation variants all reach an agent with `toolChoice: "auto"`;
- the knowledge regex classifier, forced factory input, and forced per-turn
  instructions no longer exist;
- empty text/citations and `RETRIEVAL_EMPTY` both return the same neutral
  no-evidence status;
- that status contains no instruction forbidding another search;
- an agent can receive an empty first result, issue a second
  `knowledge_search` with a different query, then finish with the second
  result's evidence and citations;
- every initial and resumed SDK run uses `maxTurns: null` and the request abort
  signal;
- max-turn-specific tests and error expectations are removed; and
- mutation approval, attachment precedence, dependency errors, streaming, and
  citation regressions continue to pass.

The retry test uses a scripted model and sequential retrieval fixture so it
asserts the actual agent loop rather than directly invoking the tool twice.

### Final browser end-to-end verification

Browser verification is the final acceptance stage, after focused tests and
the relevant Gov-Agent regression suite pass. Extend the existing Gov-Agent
E2E fixture boundary with a scripted model/retrieval scenario that records each
query and returns no evidence for the first query followed by cited evidence
for the agent's distinct reformulation. Use `playwright-cli` against the running
local application and those deterministic service fixtures:

1. Open a named, non-persistent browser session at the citizen-facing app.
2. Submit an informational question whose fixture returns no evidence for the
   agent's first query and cited evidence for a useful reformulation.
3. Observe the completed chat response and confirm that the citizen sees the
   grounded answer and citation from the successful search, without internal
   tool, prompt, LightRAG, or no-evidence wording.
4. Confirm from fixture evidence or the streamed turn record that two distinct
   `knowledge_search` queries occurred in one citizen turn.
5. Run a second ordinary non-information interaction and confirm the agent is
   not forced into `knowledge_search`.
6. Inspect browser console errors and failed network requests, save a final
   accessibility snapshot, and close the named browser session.

The verification must use element references from `playwright-cli` snapshots
for interaction. Screenshots are optional unless they materially clarify a
failure; the snapshot, console/network checks, and fixture query record are the
required evidence.

## Acceptance Criteria

- No production code classifies citizen text to force `knowledge_search`.
- `knowledge_search` remains available and the model always chooses tools with
  `toolChoice: "auto"`.
- No model-facing instruction says not to call `knowledge_search` again after
  an empty result.
- The model can reformulate and retry knowledge search within the same citizen
  turn.
- No Gov-Agent SDK run has a numeric maximum-turn limit.
- Unsupported official claims remain prohibited and successful answers retain
  citations.
- Security and mutation gates behave exactly as before.
- Focused automated tests, the relevant regression suite, and the final
  `playwright-cli` browser journey all pass.
