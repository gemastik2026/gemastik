# Gov-Agent Agent Skills evidence

This evidence directory records the browser contract used while adding progressive Skill disclosure.

## `playwright-cli` exploration

The semantic snapshot in [`playwright-cli/home.yaml`](playwright-cli/home.yaml) was captured against the local web app with:

```text
playwright-cli -s=gov-skills-evidence open --browser=chromium http://127.0.0.1:3001/
playwright-cli -s=gov-skills-evidence snapshot --filename=.../playwright-cli/home.yaml
playwright-cli -s=gov-skills-evidence close
```

It contains only public page roles, labels, and links; no cookies, headers, prompts, storage keys, or citizen data are included.

## Automated E2E

The deterministic browser contract is [`gov-agent-skill-progressive-disclosure.spec.ts`](../../../../systems/platform/web/tests/e2e/gov-agent-skill-progressive-disclosure.spec.ts). It mocks only the public conversation stream, drives the real Gov-Agent UI with semantic locators, and verifies `activate_skill`/`read_skill_resource` events plus the no-activation path.

The Supabase-backed seed and hosted-runtime checks are gated behind the existing confirmed-target flags. They are skipped unless the operator explicitly enables the target and sets `RUN_GOV_AGENT_SKILL_LIVE_E2E=true`.
