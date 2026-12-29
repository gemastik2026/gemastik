import { resolve } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { parseArgs, requireArg, requirePositiveInteger } from "./lib/contracts.ts";

type StatusCheck = readonly [context: string, integrationId: number];

interface BypassActor {
  actor_id: number;
  actor_type: "Integration";
  bypass_mode: "always";
}

interface Rule {
  type: string;
  parameters?: Record<string, unknown>;
}

interface Ruleset {
  name: string;
  target: "branch";
  enforcement: "active";
  conditions: { ref_name: { include: string[]; exclude: string[] } };
  bypass_actors: BypassActor[];
  rules: Rule[];
}

export function publicRulesets({
  promotionAppId,
  publisherAppId,
  actionsAppId,
}: {
  promotionAppId: unknown;
  publisherAppId: unknown;
  actionsAppId: unknown;
}): Ruleset[] {
  const promotion = requirePositiveInteger(promotionAppId, "ID App promosi");
  const publisher = requirePositiveInteger(publisherAppId, "ID App penerbit");
  const actions = requirePositiveInteger(actionsAppId, "ID GitHub Actions");
  if (new Set([promotion, publisher, actions]).size !== 3) {
    throw new Error("App promosi, penerbit, dan GitHub Actions harus memiliki ID berbeda");
  }

  const integrity = ["required_linear_history", "deletion", "non_fast_forward"];
  const statusChecks = (checks: readonly StatusCheck[], strict: boolean): Rule => ({
    type: "required_status_checks",
    parameters: {
      strict_required_status_checks_policy: strict,
      do_not_enforce_on_create: false,
      required_status_checks: checks.map(([context, integrationId]) => ({
        context,
        integration_id: integrationId,
      })),
    },
  });
  const ruleset = (
    name: string,
    branch: string,
    rules: Rule[],
    bypassActors: BypassActor[] = [],
  ): Ruleset => ({
    name,
    target: "branch",
    enforcement: "active",
    conditions: { ref_name: { include: [`refs/heads/${branch}`], exclude: [] } },
    bypass_actors: bypassActors,
    rules,
  });

  return [
    ruleset("Integritas staging", "staging", [
      ...integrity.map((type) => ({ type })),
      {
        type: "pull_request",
        parameters: {
          allowed_merge_methods: ["rebase"],
          dismiss_stale_reviews_on_push: true,
          require_code_owner_review: true,
          require_last_push_approval: false,
          required_approving_review_count: 0,
          required_review_thread_resolution: false,
        },
      },
      statusChecks(
        [
          ["pr-validation", actions],
          ["trusted-quality-policy", actions],
        ],
        true,
      ),
    ]),
    ruleset(
      "Penulis main",
      "main",
      [{ type: "update" }],
      [{ actor_id: promotion, actor_type: "Integration", bypass_mode: "always" }],
    ),
    ruleset("Integritas main", "main", [
      ...integrity.map((type) => ({ type })),
      statusChecks([["nightly-validation", publisher]], false),
    ]),
  ];
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = parseArgs(process.argv.slice(2));
  const rulesets = publicRulesets({
    promotionAppId: requireArg(args, "promotion-app-id"),
    publisherAppId: requireArg(args, "publisher-app-id"),
    actionsAppId: requireArg(args, "actions-app-id"),
  });
  process.stdout.write(`${JSON.stringify(rulesets, null, 2)}\n`);
}
