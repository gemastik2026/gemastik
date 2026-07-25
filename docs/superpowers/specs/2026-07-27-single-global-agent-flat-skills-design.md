# Single Global Agent and Flat Skills

**Date:** 2026-07-27  
**Status:** Implemented architecture  
**North star:** OpenAI Skill Creator

## Model

The platform runs exactly one global Agent. Institutions do not own Agent
instances, Agent prompts, or private context windows. Editable Skill packages
provide the Agent's domain and procedural guidance.

The Skill registry is flat:

```text
skills/
├── platform-orchestrator/
├── bojonegoro-ppid/
├── bojonegoro-ppid-submit-request/
├── bojonegoro-ppid-track-request/
├── health-office/
└── health-office-submit-complaint/
```

Every folder is an independent, self-contained package rooted at `SKILL.md`.
Skills may reference sibling Skills, but packages are never nested and the
database has no parent/child Skill hierarchy.

## Progressive disclosure

Runtime context follows the Skill Creator loading model:

1. Load the `name` and `description` metadata of every published Skill.
2. Let the global Agent select exactly one matching Skill from that metadata.
3. Load only the selected Skill's `SKILL.md` body.
4. Use that body to choose Knowledge behavior or a qualified MCP tool.
5. Load referenced files, scripts, or assets only when the selected Skill says
   they are needed.

Skill instructions and triggering descriptions remain editable and revisioned.
The runtime must not infer a hierarchy from Skill names, preload unselected
instructions, or replace missing Skill guidance with a hardcoded institution
router prompt. A Skill may explicitly authorize a direct conversational answer
that needs neither Knowledge nor MCP; this is how behavior such as greetings is
defined without regex shortcuts in the workflow engine.

## Knowledge and MCP

All serving Knowledge and all active, healthy MCP tools are discoverable by the
global Agent. Runtime queries do not filter these resources by institution.
MCP tools receive globally unique runtime names in the form
`<institution-slug>/<tool-name>` so a Skill can identify the intended tool.

Skill instructions are the selection mechanism for Knowledge and MCP. This is
an intentional product decision and is not a tenant-isolation security
boundary. Authentication of management actions, MCP argument validation, and
explicit confirmation before mutations remain enforced.

## Data cutover

- Replace all institution Agent rows with the deterministic global Agent ID
  `00000000-0000-4000-8000-000000000001`.
- Reset Skill packages, scenarios, evaluations, conversations, scraping state,
  and LightRAG mappings owned by the prior Agents.
- Retain institution Knowledge sources and MCP connections.
- Re-index active Knowledge revisions into one global LightRAG workspace.
- Keep `agent_id` temporarily as a compatibility foreign key that always points
  to the global Agent; it no longer represents ownership or isolation.
- Allow flat Skills to be owned by either the platform or an institution.

## Acceptance

- Exactly one row can exist in `agents`, and it cannot belong to an institution.
- Institution creation never creates an Agent.
- Workspace management opens the institution's flat Skill collection directly.
- Runtime loads published Skill metadata globally and selected instructions
  progressively.
- Knowledge retrieval uses one global workspace.
- MCP discovery spans every institution and exposes qualified runtime names.
- No runtime query uses `institution_id` as a Knowledge or MCP visibility
  boundary.
