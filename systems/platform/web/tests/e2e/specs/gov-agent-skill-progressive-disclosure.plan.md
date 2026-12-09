# Gov-Agent progressive Skill disclosure browser plan

The hosted rows run only when the confirmed platform E2E fixture is enabled; the
local browser contract uses the same public stream schema with deterministic
responses so it can run without a model or database. Hosted tests create fresh
synthetic published Skills and drive the public Gov-Agent through semantic UI
locators. The browser never inspects a system prompt, storage key, or raw citizen
data; it asserts rendered messages and safe tool-status events.

| Scenario                     | Seed                                                           | Observable assertion                                                                     |
| ---------------------------- | -------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `skill-md-only-import`       | Publish a package containing only `SKILL.md`.                  | The package is accepted and the catalog can be loaded without OpenAI metadata.           |
| `model-activation`           | Seed a Skill whose description matches a synthetic request.    | The stream contains `activate_skill` success and the response reflects the Skill body.   |
| `irrelevant-no-activation`   | Seed an unrelated Skill.                                       | A normal public-information question produces no activation status.                      |
| `explicit-dollar-activation` | Use a canonical `$progressive-disclosure-<tag>` leading token. | The stream activates that exact Skill.                                                   |
| `resource-read`              | Add `references/alur.md` to the published package.             | The stream contains `read_skill_resource` success and only the requested reference text. |
| `activation-deduplication`   | Ask for the same Skill twice in one conversation.              | The second turn has no duplicate activation side effect.                                 |
| `revision-refresh`           | Publish a new revision with a changed body.                    | A new conversation sees the new revision after live reload.                              |
| `unpublish-revocation`       | Unpublish the active revision.                                 | A fresh turn no longer activates the withdrawn Skill.                                    |
| `resource-denial`            | Request a resource before activation or with an invalid path.  | The read fails closed with a safe stream error and no storage detail.                    |
| `mcp-regression`             | Keep a read-only MCP fixture alongside the Skill.              | Existing MCP tool status and answer behavior remain unchanged.                           |

Run the seed through the test runner, then attach the printed `tw-*` session with `playwright-cli attach`, `resume`, and `snapshot` before healing locators. Evidence is sanitized before it is committed.
