# Gov-Agent Figure 1 Redesign

## Objective

Replace the incomplete Figure 1 source with a publication-ready, monochrome
architecture diagram that accurately represents the three-layer Gov-Agent
architecture described in the Methods section. Keep the editable draw.io source,
the PNG used by LaTeX, and the EPS submission artifact synchronized.

## Scope

The synchronized artifacts are:

- `Gov-Agent_AIP_ICOMCOS_Source/Gov-Agent_AIP_ICOMCOS_Revised_Punctuation_Source/figure 1.drawio`
- `Gov-Agent_AIP_ICOMCOS_Source/Gov-Agent_AIP_ICOMCOS_Revised_Punctuation_Source/gov_agent_architecture.png`
- `Gov-Agent_AIP_ICOMCOS_Source/Gov-Agent_AIP_ICOMCOS_Revised_Punctuation_Source/fig_1.eps`

The LaTeX figure reference and caption remain unchanged unless export validation
shows that a file reference must be corrected.

## Visual Structure

The diagram uses a portrait, top-to-bottom layout suited to the paper's figure
width. It contains three clearly labeled containers:

1. **Access layer**
   - Citizen
   - Web conversational interface
2. **Platform layer**
   - Agent orchestrator as the central coordination component
   - Local inference engine
   - LightRAG engine
   - Official knowledge base
   - Scrape and ingestion
   - Service Skill registry
   - Audit log and conversation state
   - Validation and confirmation gate
3. **Institution layer**
   - MCP client and institution adapter
   - Existing PPID system

The platform layer groups retrieval components on one side, central
orchestration and governance components in the middle, and inference and Service
Skill components on the other side. This keeps the central orchestration legible
without duplicating Figure 2's detailed interaction branches.

## Information Flow

- Citizen and web interface exchange questions, data, review information, and
  confirmations.
- The web interface and agent orchestrator maintain a bidirectional conversation.
- The orchestrator invokes the local inference engine for intent interpretation
  and response generation.
- The orchestrator queries LightRAG, which retrieves evidence from the official
  knowledge base.
- Scrape and ingestion updates the official knowledge base.
- The orchestrator loads constraints and workflow guidance from the Service Skill
  registry.
- The orchestrator records workflow state and tool outcomes in the audit and
  conversation-state component.
- Consequential actions pass from the orchestrator through the validation and
  confirmation gate.
- Approved operations pass through the MCP client and institution adapter to the
  existing PPID system; authoritative results return along the same controlled
  path.

## Monochrome Styling

- Use only black, white, and neutral grayscale.
- Use white node fills and light-gray container fills.
- Use solid borders for components and thicker borders for layer containers.
- Use solid arrows for primary runtime flows, dashed arrows for configuration or
  ingestion relationships, and bidirectional arrows where responses return
  through the same interface.
- Use bold text for component names and smaller regular text for short roles.
- Avoid shadows, gradients, decorative icons, and color-dependent meaning.
- Keep text and line contrast suitable for grayscale printing.

## Content Constraints

- Use English labels to match the manuscript.
- Correct existing spelling errors such as `LightRAG enginer`.
- Keep labels concise enough to remain legible at the paper's final figure size.
- Do not imply direct database access by the language model.
- Preserve the PPID system as the authoritative executor of institutional rules
  and transactions.
- Do not reproduce Figure 2's informational/read-only/submission decision tree.

## Validation

- Validate the draw.io XML for well-formedness, unique cell identifiers, required
  root cells, and valid edge geometry.
- Export the draw.io source to PNG and EPS from the same final source.
- Confirm that all three artifacts have a newer timestamp and consistent visual
  content.
- Render and inspect the PNG at full size and at approximate paper-column size.
- Confirm that no colored pixels remain apart from antialiasing grayscale values.
- Rebuild the paper when the available LaTeX toolchain supports it and confirm
  that Figure 1 is readable and not clipped.
