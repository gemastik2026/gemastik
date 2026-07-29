# Paper System Architecture Design

## Objective

Revise the `System Architecture` subsection and Figure 1 in `paper%20ku.md`
so they describe the implemented project accurately without excessive
implementation detail or technology terminology.

## Scope

The change covers:

- the System Architecture paragraph;
- the Figure 1 architecture diagram; and
- the Figure 1 caption.

The adjacent Knowledge Retrieval and Service Workflow subsections remain
unchanged unless a direct contradiction must be corrected.

## Architecture

Figure 1 presents an end-to-end flow with three main parts:

1. The citizen uses the Gov-Agent Portal for conversation and attachments.
2. The Gov-Agent Platform contains the single Gov-Agent, Service Skills,
   pre-transaction validation and confirmation, the Knowledge Service, and
   platform-managed configuration and conversation state.
3. The PPID-owned service system remains outside the platform and retains its
   service rules, operational records, and officer processes.

Informational requests remain within the Gov-Agent Platform. The Knowledge
Service retrieves evidence from indexed official documents and returns cited
answers. Transactional requests use Service Skills to collect required data.
The platform validates the submission and requires review and confirmation
before invoking the PPID service through MCP.

## Diagram

The diagram uses a left-to-right flow:

`Citizen ↔ Gov-Agent Portal → Gov-Agent Platform ↔ PPID-Owned Service System`

Inside the Gov-Agent Platform boundary, the diagram shows:

- Single Gov-Agent;
- Service Skills;
- validation, review, and confirmation;
- Knowledge Service; and
- platform data for agent configuration, skills, knowledge metadata, and
  conversation state.

The PPID boundary shows only the service endpoint, private service API,
operational records, and officer workspace. Ports, containers, model names,
database products, and credential details are omitted.

## Writing Style

The paragraph will use concise academic English and functional descriptions.
`Service Skills`, `Knowledge Service`, and `MCP` are retained because they are
central concepts in the paper. Other product or framework names are excluded
from this subsection.

## Acceptance Criteria

- Knowledge Service is visibly part of Gov-Agent Platform.
- The diagram distinguishes platform-owned functions from the PPID-owned
  service system.
- The paragraph matches the implemented information and transaction paths.
- The caption explains the two paths without listing implementation details.
- The subsection does not claim separate intent-classifier, router, or
  conversation-manager services that do not exist as independent components.
