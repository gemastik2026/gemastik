# Gov-Agent Workflow Diagrams: Implementation Notes

These figures describe repository implementation and configured behavior. Source and schema definitions establish capability; they do not prove that a particular external deployment is connected or operating.

## Figure 2 - Agent orchestration and confirmation

**Diagram form.** Figure 2 uses a native PlantUML activity diagram with top-to-bottom flow, request-type routing, decision diamonds, and a validation loop. A revision invalidates earlier checks, collects changed request data, repeats validation, and returns to a renewed summary. Only the explicit approval branch reaches the guarded MCP write; cancellation returns without dispatching that write. Labels describe responsibilities and operations rather than source function names. The figure omits the PPID-specific public archive search; the PPID Skill is cited below only as a concrete implementation example.

**Components examined.** The conversational agent is assembled per turn in `systems/platform/web/lib/gov-agent/agent-factory.ts` by `buildGovConversationAgent`. It combines an Agents SDK `Agent`, platform tools, published institutional MCP servers, and the platform submission wrappers. `turn-runner.ts` (`runGovAgentTurn`) executes model/tool turns and persists pending interaction state. Skill catalog activation, resource loading, revision state, and instruction wrapping are implemented in `skill-runtime.ts`, `skill-resource-repository.ts`, and `live-agent.ts`.

**Source locations.** [Agent construction](../../systems/platform/web/lib/gov-agent/agent-factory.ts#L162), [turn orchestration](../../systems/platform/web/lib/gov-agent/turn-runner.ts#L438), [Skill registry](../../systems/platform/web/lib/gov-agent/skill-runtime.ts#L124), and [PPID Skill and package generation](../../systems/platform/web/scripts/bootstrap-ppid-mvp.ts#L299).

**Intent, skills, and tools.** `agent-instructions.ts` builds model guidance from live Skills and tool bindings. `skill-tools.ts` builds one wrapper for each available mutation and requires an operation-to-Skill binding. The generated PPID Skills, including `SKILL.md`, `references/alur-layanan.md`, and `references/data-dan-tool.md`, are defined and published by `scripts/bootstrap-ppid-mvp.ts`; the runtime loads persisted package revisions. Skill procedure text guides tool selection. The enforced write boundary is the platform wrapper and gate, rather than Skill prose alone.

**Knowledge retrieval.** `agent-factory.ts` exposes `knowledge_search`, implemented through `lib/lightrag/information.ts` and `lib/lightrag/client.ts`. The AI plane's `app/query.py` calls LightRAG in mixed mode with reranking and references. The platform projects returned document references into citations. Empty evidence produces an explicit no-evidence path; transport or dependency failures are reported. The figure labels evidence returned, rather than claiming the repository implements an independent evidence-sufficiency score. The PPID information Skill also directs PPID archive searches to `ppid.search_public_information`.

**Retrieval source locations.** [Knowledge tool](../../systems/platform/web/lib/gov-agent/agent-factory.ts#L187), [LightRAG answer and citation projection](../../systems/platform/web/lib/lightrag/information.ts#L79), [AI-plane query service](../../systems/ai-plane/app/query.py#L43), and [PPID archive search Skill procedure](../../systems/platform/web/scripts/bootstrap-ppid-mvp.ts#L299).

**Validation, confirmation, revision, and cancellation.** `service.ts` calls the operation's bound, read-only validator and fingerprints arguments after validation. `turn-runner.ts` rechecks the submission when an SDK tool interruption occurs. `gatekeeper.ts` (`handleMutationInterruption`, `transitionGate`, and `assertExecutionAuthorized`) generates the review-consent prompt, processes consent/cancellation, resets approval when arguments change, and requires matching operation, arguments, and validation fingerprint before execution. `skill-tools.ts` sets `needsApproval: true`. The submit wrapper checks gate state again immediately before dispatch. A changed draft must obtain new applicable checks and review. Rejected pending submissions resume the run without dispatching the write. Audit events and workflow/run state are committed through `service.ts` and `repository.ts`; event insertion has a best-effort legacy fallback.

**Gate and attachment source locations.** [Bound validation and fingerprint](../../systems/platform/web/lib/gov-agent/service.ts#L347), [gate transitions and cancellation](../../systems/platform/web/lib/gov-agent/gatekeeper.ts#L190), [execution authorization](../../systems/platform/web/lib/gov-agent/gatekeeper.ts#L395), [approval-required submission wrapper](../../systems/platform/web/lib/gov-agent/skill-tools.ts#L162), [attachment preparation](../../systems/platform/web/lib/gov-agent/attachments/orchestration.ts#L10), [attachment review locking and invalidation](../../systems/platform/web/lib/gov-agent/attachments/repository.ts#L403), and [persisted turn boundary](../../systems/platform/web/lib/gov-agent/service.ts#L463).

**Read-only status.** `agent-instructions.ts` identifies available non-mutation tools and directs status requests to institutional status tools. The PPID Skill binds `ppid.lookup_status`; the PPID MCP tool calls the backend and projects the returned status. It is exposed as a read-only tool, outside the submission approval wrapper.

**Read-only source locations.** [Per-turn read-only tool filter](../../systems/platform/web/lib/gov-agent/agent-factory.ts#L438), [PPID status Skill binding](../../systems/platform/web/scripts/bootstrap-ppid-mvp.ts#L234), and [PPID MCP server tool registration](../../systems/ppid/mcp-server/src/ppid/server.ts#L294).

## Figure 3 - PPID MCP execution

**Participants and messages.** The platform MCP client is the Agents SDK's `MCPServerStreamableHttp`, configured in `agent-factory.ts` with a live-tool allow-list. The guarded mutation path is `skill-tools.ts` to `turn-runner.ts` to `createDispatchMutationFn` in `mutation-dispatch.ts` to `callRuntimeMcpToolForServerParsing` in `lib/mcp/service.ts` to `lib/mcp/gateway.ts`. The institution-specific adapter is `systems/ppid/mcp-server/src/ppid/server.ts`; `PpidClient` in `client.ts` calls PPID integration endpoints. Backend routes are in `systems/ppid/api/app/api/integration.py`; record creation and ticket generation are in `services/information_requests.py`.

The sequence diagram follows the Kubernetes system-flow example: neutral component boxes identify each participant's role and name, while numbered arrows describe the main interactions in plain language. Function and tool names are omitted from diagram labels. The backend database is shown behind the PPID service; Gov-Agent has no direct database call.

**Execution source locations.** [MCP mutation dispatch](../../systems/platform/web/lib/gov-agent/mutation-dispatch.ts#L231), [runtime validator](../../systems/platform/web/lib/mcp/service.ts#L582), [runtime MCP invocation](../../systems/platform/web/lib/mcp/service.ts#L715), [PPID MCP tool registration](../../systems/ppid/mcp-server/src/ppid/server.ts#L294), [PPID create route](../../systems/ppid/api/app/api/integration.py#L353), and [backend record and ticket creation](../../systems/ppid/api/app/services/information_requests.py#L142).

**Real PPID integration path.** PPID exposes concrete validate, create, lookup, public-information search, and reconciliation operations. Draft validation reaches the PPID API for complete drafts. `ppid.create_information_request` validates again in the adapter, then `PpidClient.createWithDocuments` sends the integration request to `/integration/v1/information-requests`. The PPID backend performs validation and document checks, creates or resolves an idempotent result, and returns `status` and `ticket_number`. The platform extracts a ticket from the structured backend response; it does not generate a ticket. If the MCP call is uncertain or the response lacks a usable ticket, the dispatch path does not claim a successful submission and routes to handoff. The sequence abstracts transport and endpoint details outside this concrete example; it does not imply direct database access by the LLM.

**Synthetic and mock systems.** PPID has an implemented API, MCP adapter, integration client, contracts, database service, and a real-integration MCP test suite. This establishes an executable integration path in the repository, not proof of connection to a deployed government installation. Dukcapil and DPMPTSP explicitly describe their data as synthetic; their READMEs state that there is no production SIAK connection and no production OSS connection. Mock clients, fixtures, and `ScriptedModel` in platform tests are test mechanisms, not evidence of production execution.

## Differences and limits

- Current PPID submissions use one combined summary-and-consent prompt; the gate also supports older persisted consent/review states. The diagrams represent the current combined prompt.
- A confirmed PPID submission is revalidated by the institutional backend. Backend rules remain authoritative even after platform validation.
- The current PPID information-request document policy marks TOR optional, while the backend can require TOR for specific purposes. That conditional backend rule can still reject a request.
- Cancellation prevents the pending write from being dispatched. It does not establish deletion of stored conversation messages or uploaded attachments.
- A handoff event records a reason and workflow state. Automatic assignment to a named officer was not found.
- Free-chat affirmative and negative replies are recognized by deterministic patterns in `gatekeeper.ts`. The diagram's approval branch means an accepted pending confirmation, not a general guarantee that every natural-language consent phrase is understood.
- Institution Skills and MCP connections are configured from live persisted platform state. Repository source alone cannot establish their current deployment configuration or external service availability.
- Attachment review preparation, locking, and invalidation are platform behaviors; binary attachment content is handled by platform/adapter code and policy checks rather than shown as a citizen-facing API guarantee.

## Captions

**FIGURE 2. Agent orchestration workflow showing intent-based routing, service validation, and citizen confirmation before institutional write operations.**

**FIGURE 3. Sequence of an approved service submission through MCP, showing confirmation enforcement, institutional execution, and backend-derived transaction results.**

## Rendering and inspection

PlantUML 1.2026.6 rendered both SVGs. Figure 2 is a native PlantUML activity diagram. Chromium rasterized its SVG to a 2067 x 2067 PNG tagged at 300 DPI (approximately 175 mm square). PlantUML rendered Figure 3's sequence PNG directly; it is tagged at 331 DPI for a 175 mm target width. Figure 3 follows the neutral, role-labeled, numbered-message style of the [Kubernetes system-flow example](https://kubernetes.io/docs/contribute/style/diagram-guide/#example-3-k8s-system-flow). Both exported PNGs were visually inspected at publication dimensions.
