import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { isRecord } from "../scripts/lib/contracts.ts";
import { publicRulesets } from "../scripts/public-rulesets.ts";

interface ScriptLine {
  line: number;
  text: string;
}

function readModule(relative: string): string {
  return readFileSync(fileURLToPath(new URL(`../${relative}`, import.meta.url)), "utf8");
}

function readRoot(relative: string): string {
  return readFileSync(fileURLToPath(new URL(`../../../${relative}`, import.meta.url)), "utf8");
}

function parseRecord(text: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(text);
  if (!isRecord(parsed)) throw new Error("Dokumen JSON harus berupa objek");
  return parsed;
}

function runScriptLines(content: string): ScriptLine[] {
  const lines = content.split(/\r?\n/);
  const scriptLines: ScriptLine[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const current = lines[index];
    if (current === undefined) continue;
    const match = current.match(/^(\s*)run:\s*(.*)$/);
    if (!match) continue;
    const indent = (match[1] ?? "").length;
    const inline = match[2] ?? "";
    if (inline && !/^[|>]/.test(inline)) {
      scriptLines.push({ line: index + 1, text: inline });
      continue;
    }
    let cursor = index + 1;
    while (cursor < lines.length) {
      const candidate = lines[cursor];
      if (candidate === undefined) break;
      const indentText = candidate.match(/^\s*/)?.[0] ?? "";
      if (candidate.trim().length !== 0 && indentText.length <= indent) break;
      scriptLines.push({ line: cursor + 1, text: candidate });
      cursor += 1;
    }
    index = cursor - 1;
  }
  return scriptLines;
}

const workflows = {
  nightly: readRoot(".github/workflows/nightly.yml"),
  fullValidation: readRoot(".github/workflows/full-validation.yml"),
  ephemeral: readRoot(".github/workflows/ephemeral-staging.yml"),
  promote: readRoot(".github/workflows/promote.yml"),
};

void test("template workflow berada di root dengan jadwal, dispatch, dan concurrency yang dikunci", () => {
  assert.match(workflows.nightly, /cron:\s*"17 18 \* \* \*"/);
  assert.match(workflows.nightly, /workflow_dispatch:/);
  assert.match(workflows.nightly, /group:\s*nightly-ephemeral-staging/);
  assert.match(workflows.nightly, /cancel-in-progress:\s*false/);
  assert.doesNotMatch(workflows.nightly, /pull_request/);
  assert.doesNotMatch(workflows.ephemeral, /pull_request_target/);
  assert.doesNotMatch(workflows.promote, /pull_request_target/);
  assert.equal(
    existsSync(fileURLToPath(new URL("../.github/workflows/nightly.yml", import.meta.url))),
    false,
  );
  assert.equal(
    existsSync(
      fileURLToPath(new URL("../.github/workflows/ephemeral-staging.yml", import.meta.url)),
    ),
    false,
  );
  assert.equal(
    existsSync(fileURLToPath(new URL("../.github/workflows/promote.yml", import.meta.url))),
    false,
  );
});

void test("semua action pihak ketiga dipatok ke SHA penuh", () => {
  for (const [name, content] of Object.entries(workflows)) {
    for (const line of content.split(/\r?\n/)) {
      const match = line.match(/^\s*uses:\s+([^#\s]+)/);
      if (!match) continue;
      const action = match[1];
      if (action === undefined) continue;
      if (action.startsWith("./")) continue;
      assert.match(action, /^[^@\s]+@[0-9a-f]{40}$/, `${name}: ${action}`);
    }
  }
});

void test("kontrak run satu repo memakai input workflow snake_case dan tanpa dispatch lama", () => {
  const contract = parseRecord(readModule("config/run-contract.json"));
  assert.equal(contract["repository"], "gemastik2026/gemastik");
  assert.equal(contract["workflowPath"], ".github/workflows/nightly.yml");
  const requiredInputs = contract["requiredInputs"];
  assert.ok(isRecord(requiredInputs));
  assert.deepEqual(Object.keys(requiredInputs).sort(), [
    "candidate_sha",
    "expected_main_sha",
    "mode",
    "promotion_enabled",
  ]);
  for (const key of Object.keys(requiredInputs)) {
    assert.match(key, /^[a-z][a-z0-9_]*$/);
  }
  assert.equal(
    existsSync(fileURLToPath(new URL("../scripts/dispatch-public.mjs", import.meta.url))),
    false,
  );
  assert.equal(
    existsSync(fileURLToPath(new URL("../config/public-workflow-contract.json", import.meta.url))),
    false,
  );
  assert.equal(existsSync(fileURLToPath(new URL("../config/rulesets", import.meta.url))), false);
  assert.match(workflows.fullValidation, /^on:\s*\n {2}workflow_call:/m);
  assert.doesNotMatch(workflows.fullValidation, /^ {2}(?:workflow_dispatch|push|schedule):/m);
  assert.match(workflows.nightly, /uses: \.\/\.github\/workflows\/full-validation\.yml/);
  assert.match(workflows.nightly, /uses: \.\/\.github\/workflows\/ephemeral-staging\.yml/);
  assert.match(workflows.nightly, /uses: \.\/\.github\/workflows\/promote\.yml/);
  for (const content of [workflows.nightly, workflows.ephemeral, workflows.promote]) {
    assert.doesNotMatch(
      content,
      /public_workflow_run_id|public_run_attempt|private_run_id|private_run_attempt|dispatch-public|dispatch_public|await_public/,
    );
    assert.doesNotMatch(content, /gemastik-infra/);
  }
});

void test("promosi tidak melakukan checkout kandidat dan memakai hook serta status wajib", () => {
  assert.doesNotMatch(workflows.promote, /ref:\s*\$\{\{\s*inputs\.candidate_sha/);
  assert.match(workflows.promote, /--context nightly-validation/);
  assert.match(workflows.promote, /--execute-push true/);
  assert.match(
    workflows.promote,
    /--hook-dir "\$GITHUB_WORKSPACE\/infra\/ephemeral-staging\/hooks"/,
  );
  assert.match(workflows.promote, /environment:\s*nightly-status/);
  assert.match(workflows.promote, /environment:\s*promotion/);
  assert.match(workflows.ephemeral, /environment:\s*staging-supervisor/);
  assert.match(workflows.ephemeral, /infra\/ephemeral-staging\/scripts\/runner-guard\.ts/);
  assert.match(workflows.ephemeral, /infra\/ephemeral-staging\/scripts\/jit-runner\.ts/);
  assert.match(workflows.ephemeral, /if:\s*always\(\)/);
  assert.match(workflows.ephemeral, /finalizer-evidence\.ts/);
  assert.match(workflows.promote, /finalizer-evidence/);
  assert.doesNotMatch(workflows.promote, /secrets:\s*inherit/);
  assert.doesNotMatch(workflows.ephemeral, /secrets:\s*inherit/);
});

void test("audit trusted M checkout dan validasi HEAD kandidat konsisten", () => {
  for (const [name, content] of Object.entries({
    nightly: workflows.nightly,
    ephemeral: workflows.ephemeral,
    promote: workflows.promote,
  })) {
    assert.match(content, /ref:\s*\$\{\{\s*github\.sha\s*\}\}/, name);
    assert.match(content, /Validasi checkout trusted M/, name);
    assert.doesNotMatch(content, /ref:\s*\$\{\{\s*env\.CANDIDATE_REVISION/, name);
  }
  const checkouts = workflows.fullValidation.match(/uses: actions\/checkout@/g) ?? [];
  const candidate = workflows.fullValidation.match(/Validasi checkout kandidat/g) ?? [];
  const trusted = workflows.fullValidation.match(/Validasi checkout trusted M/g) ?? [];
  assert.equal(checkouts.length, candidate.length + trusted.length);
  assert.ok(trusted.length >= 2);
  const release = workflows.fullValidation.slice(
    workflows.fullValidation.indexOf("  release-validation:"),
  );
  assert.match(release, /ref:\s*\$\{\{\s*github\.sha\s*\}\}/);
  assert.match(release, /verify-required-jobs\.ts --mode main --require-security --expected-jobs/);
  assert.doesNotMatch(release, /ref:\s*\$\{\{\s*env\.CANDIDATE_REVISION/);
});

void test("skrip shell workflow tidak menginterpolasi ekspresi langsung", () => {
  for (const [name, content] of Object.entries(workflows)) {
    for (const line of runScriptLines(content)) {
      assert.doesNotMatch(line.text, /\$\{\{/, `${name}:${String(line.line)} harus lewat env`);
    }
  }
});

void test("workflow memakai helper metadata run untuk identitas triggering actor", () => {
  const used = {
    nightly: workflows.nightly,
    fullValidation: workflows.fullValidation,
    promote: workflows.promote,
  };
  for (const [name, content] of Object.entries(used)) {
    assert.doesNotMatch(content, /github\.triggering_actor_id/, name);
    assert.match(content, /resolve-triggering-actor\.ts/, name);
    assert.match(content, /steps\.triggering_actor\.outputs\.triggering_actor_id/, name);
    assert.match(content, /steps\.triggering_actor\.outputs\.triggering_actor_login/, name);
  }
  const count = (content: string) => (content.match(/resolve-triggering-actor\.ts/g) ?? []).length;
  assert.equal(count(workflows.nightly), 1);
  assert.equal(count(workflows.fullValidation), 1);
  assert.equal(count(workflows.promote), 3);
  assert.match(workflows.nightly, /vars\.CI_NIGHTLY_ACTIVE == 'true'/);
});

void test("workflow gagal tertutup dan tidak memakai continue-on-error", () => {
  for (const [name, content] of Object.entries(workflows)) {
    assert.doesNotMatch(content, /continue-on-error\s*:\s*true/, name);
    assert.doesNotMatch(content, /\|\|\s*true/, name);
    assert.doesNotMatch(content, /secrets:\s*inherit/, name);
  }
  assert.match(workflows.nightly, /should_run == 'true'/);
  assert.match(workflows.ephemeral, /validate-inputs\.ts/);
  assert.match(workflows.promote, /validate-inputs\.ts/);
});

function jobBlock(workflow: string, jobName: string): string {
  const lines = workflow.split(/\r?\n/);
  const start = lines.findIndex((line) => line === `  ${jobName}:`);
  assert.notEqual(start, -1, `Job ${jobName} tidak ditemukan`);
  const next = lines.findIndex(
    (line, index) => index > start && /^ {2}[A-Za-z0-9_-]+:\s*$/.test(line),
  );
  return lines.slice(start, next === -1 ? lines.length : next).join("\n");
}

void test("job JIT staging hanya menunggu status lewat executable tetap image penerima", () => {
  const staging = jobBlock(workflows.ephemeral, "staging");
  assert.match(staging, /permissions:\s*\n\s+actions:\s*read/);
  assert.match(staging, /wait_command="\/opt\/gemastik-jit\/bin\/wait-for-status"/);
  assert.match(
    staging,
    /if \[\[ -L "\$wait_command" \|\| ! -f "\$wait_command" \|\| ! -x "\$wait_command" \]\]/,
  );
  assert.match(staging, /exit 1/);
  assert.match(staging, /\| timeout 175m "\$wait_command"/);
  assert.match(staging, /"action":"wait-for-status"/);
  for (const forbidden of [
    /actions\/checkout@/,
    /actions\/upload-artifact@/,
    /actions\/download-artifact@/,
    /\binfra\/ephemeral-staging\//,
    /\bscripts\//,
    /CONTROLLER_ROOT/,
    /RUN_ROOT/,
    /\bdocker\b/i,
    /\bssh\b/,
    /SUPERVISOR_/,
    /\bsecrets\./,
    /\bgit\s+(?:init|fetch|checkout|clone)\b/,
    /\bnode\b/,
    /\bnpm\b/,
    /\bstaging-suite\b/,
    /\bupload-artifact\b/,
  ]) {
    assert.doesNotMatch(staging, forbidden, `staging tidak boleh memuat ${String(forbidden)}`);
  }
});

void test("workflow hanya memanggil fixed command supervisor lewat stdin tanpa remote shell umum", () => {
  const lines = workflows.ephemeral.split(/\r?\n/);
  const sshLines = lines.filter((line) => /^\s*timeout \d+m ssh\s/.test(line));
  assert.equal(sshLines.length, 7);
  const expectedCommands = new Set([
    "~/.gemastik/bin/staging-reserve",
    "~/.gemastik/bin/staging-broker",
    "~/.gemastik/bin/jit-launcher",
    "~/.gemastik/bin/staging-evidence",
    "~/.gemastik/bin/staging-finalizer",
    "~/.gemastik/bin/staging-cancel",
    "~/.gemastik/bin/staging-release",
  ]);
  const seenCommands = new Set<string>();
  for (const line of sshLines) {
    const match = line.match(
      /timeout \d+m ssh "\$\{ssh_opts\[@\]\}" "\$\{SUPERVISOR_USER\}@\$\{SUPERVISOR_HOST\}" (~\/\.gemastik\/bin\/[a-z-]+) < "\$REQUEST_FILE"/,
    );
    assert.ok(match, `Pemanggilan SSH tidak sesuai kontrak fixed command: ${line}`);
    const command = match[1];
    assert.ok(command !== undefined);
    assert.equal(expectedCommands.has(command), true);
    seenCommands.add(command);
    assert.doesNotMatch(
      line,
      /\b(?:bash|sh|node|cat|git|mkdir|rm|chmod|python3?)\b|;|&&|\|\||\$\(/,
    );
  }
  assert.deepEqual(seenCommands, expectedCommands);
  assert.doesNotMatch(workflows.ephemeral, /\/opt\/gemastik-ephemeral\/bin/);
  assert.doesNotMatch(workflows.ephemeral, /\/srv\/ephemeral-staging\/runs/);
  assert.doesNotMatch(workflows.ephemeral, /JIT_LAUNCHER_PATH|JIT_LAUNCHER_SHA256/);
  assert.doesNotMatch(workflows.ephemeral, /supervisor\.ts|start-jit-runner\.ts/);
  assert.doesNotMatch(workflows.ephemeral, /cat \/var\/lib\/ephemeral-staging/);
  assert.equal((workflows.ephemeral.match(/-o ClearAllForwardings=yes/g) ?? []).length, 7);
  assert.equal((workflows.ephemeral.match(/-o PermitLocalCommand=no/g) ?? []).length, 7);
  assert.equal((workflows.ephemeral.match(/mode: 0o600/g) ?? []).length, 7);
});

void test("reservasi nightly dilakukan sebelum registrasi runner JIT dengan pembatalan yatim", () => {
  const provision = jobBlock(workflows.ephemeral, "provision");
  const reserveIndex = provision.indexOf("Ajukan reservasi slot host untuk nightly");
  const registrarIndex = provision.indexOf("Buat token pendaftar runner JIT");
  const jitIndex = provision.indexOf("Daftarkan runner JIT satu job");
  const provisionIndex = provision.indexOf("Kirim request provisioning tervalidasi");
  const cancelIndex = provision.indexOf("Batalkan reservasi nightly yang tidak terpakai");
  assert.ok(reserveIndex >= 0);
  assert.ok(registrarIndex > reserveIndex);
  assert.ok(jitIndex > registrarIndex);
  assert.ok(provisionIndex > jitIndex);
  assert.ok(cancelIndex > provisionIndex);
  assert.match(provision, /timeout-minutes: 90/);
  assert.match(provision, /id: reserve/);
  assert.match(provision, /staging-reserve/);
  assert.match(provision, /steps\.reserve\.outcome == 'success'/);
  assert.match(provision, /steps\.broker_provision\.outcome != 'success'/);
  assert.match(provision, /~\/\.gemastik\/bin\/staging-cancel/);
  assert.match(provision, /SUPERVISOR_HOST:/);
  assert.match(provision, /SUPERVISOR_USER:/);
  assert.match(provision, /workflowRef:/);
  assert.match(provision, /candidateSha:/);
  assert.match(provision, /expectedMainSha:/);
  const cleanup = jobBlock(workflows.ephemeral, "cleanup");
  const finalizeIndex = cleanup.indexOf("Musnahkan runtime dan terbitkan bukti cleanup");
  const runnerRemovalIndex = cleanup.indexOf("Hapus registrasi runner yang tersisa");
  const releaseIndex = cleanup.indexOf("Lepas slot nightly setelah cleanup dan penghapusan runner");
  assert.ok(finalizeIndex >= 0);
  assert.ok(runnerRemovalIndex > finalizeIndex);
  assert.ok(releaseIndex > runnerRemovalIndex);
  assert.match(cleanup, /~\/\.gemastik\/bin\/staging-release/);
  const releaseStep = cleanup.slice(releaseIndex);
  assert.match(releaseStep, /SUPERVISOR_HOST:/);
  assert.match(releaseStep, /SUPERVISOR_USER:/);
  assert.match(cleanup, /runnerRemoved: e\.RUNNER_REMOVED === "true"/);
});

void test("finalizer mengambil bukti staging dari supervisor via fixed command terpisah tanpa eksekusi artefak", () => {
  const cleanup = jobBlock(workflows.ephemeral, "cleanup");
  assert.doesNotMatch(cleanup, /actions\/download-artifact@/);
  assert.match(
    cleanup,
    /~\/\.gemastik\/bin\/staging-evidence < "\$REQUEST_FILE" > "\$evidence_tmp"/,
  );
  assert.match(cleanup, /inventaris cleanup wajib tersedia/);
  assert.doesNotMatch(cleanup, /`runner:\$\{process\.env\.RUNNER_ID\}`/);
  assert.match(cleanup, /test -s "\$evidence_tmp"/);
  assert.match(cleanup, /mv "\$evidence_tmp" evidence\/staging\/staging-evidence\.json/);
  assert.match(cleanup, /--staging-evidence evidence\/staging\/staging-evidence\.json/);
  assert.equal((cleanup.match(/name: staging-evidence-/g) ?? []).length, 1);
  assert.equal((cleanup.match(/uses: actions\/upload-artifact@/g) ?? []).length, 3);
  assert.match(cleanup, /if: needs\.staging\.result == 'success'/);
  assert.doesNotMatch(cleanup, /chmod \+x\s+evidence|(?:node|bash|sh)\s+evidence\//);
});

void test("gate provisioning, API job ID, HMAC finalizer, dan cleanup JIT tetap dipertahankan", () => {
  assert.match(workflows.ephemeral, /STAGING_ISOLATION_VERIFIED/);
  assert.match(
    workflows.ephemeral,
    /Provisioning diblokir sampai isolasi GPU dan runner lulus uji penerimaan/,
  );
  assert.match(workflows.ephemeral, /validate-inputs\.ts/);
  assert.match(workflows.ephemeral, /runner-guard\.ts/);
  assert.equal(
    (
      workflows.ephemeral.match(
        /gh api --paginate --slurp "repos\/\$GITHUB_REPOSITORY\/actions\/runs\/\$GITHUB_RUN_ID\/attempts\/\$GITHUB_RUN_ATTEMPT\/jobs\?filter=all&per_page=100"/g,
      ) ?? []
    ).length,
    2,
  );
  assert.match(workflows.ephemeral, /select\(\.name == "staging"/);
  assert.match(workflows.ephemeral, /select\(\.name == "cleanup"/);
  assert.match(workflows.ephemeral, /EVIDENCE_HMAC_SECRET/);
  assert.match(workflows.ephemeral, /--secret-env EVIDENCE_HMAC_SECRET/);
  assert.match(workflows.ephemeral, /finalizer-evidence\.ts create/);
  assert.match(workflows.ephemeral, /finalizer-evidence\.ts verify/);
  assert.match(workflows.ephemeral, /jit-runner\.ts --command verify-removed/);
  assert.match(
    workflows.ephemeral,
    /gh api --method DELETE "repos\/\$GITHUB_REPOSITORY\/actions\/runners\/\$RUNNER_ID"/,
  );
  assert.match(workflows.ephemeral, /if: always\(\) && needs\.provision\.outputs\.run_key != ''/);
  assert.match(workflows.ephemeral, /steps\.cleanup_runner\.outcome == 'success'/);
});

void test("ruleset staging mewajibkan hanya status pr-validation tanpa CODEOWNERS", () => {
  const actionsAppId = 333;
  const rulesets = publicRulesets({
    promotionAppId: 111,
    publisherAppId: 222,
    actionsAppId,
  });
  const staging = rulesets.find((ruleset) => ruleset.name === "Integritas staging");
  assert.ok(staging);
  const statusRule = staging.rules.find((rule) => rule.type === "required_status_checks");
  assert.ok(statusRule);
  const parameters = statusRule.parameters;
  assert.ok(isRecord(parameters));
  assert.equal(parameters["strict_required_status_checks_policy"], true);
  const checks = parameters["required_status_checks"];
  assert.ok(Array.isArray(checks));
  const parsed = checks.map((entry: unknown) => {
    assert.ok(isRecord(entry));
    return { context: entry["context"], integrationId: entry["integration_id"] };
  });
  assert.deepEqual(parsed, [{ context: "pr-validation", integrationId: actionsAppId }]);
  const pullRequest = staging.rules.find((rule) => rule.type === "pull_request");
  assert.ok(pullRequest);
  assert.equal(pullRequest.parameters?.["require_code_owner_review"], false);
  const main = rulesets.find((ruleset) => ruleset.name === "Integritas main");
  assert.ok(main);
  const mainStatus = main.rules.find((rule) => rule.type === "required_status_checks");
  assert.ok(mainStatus);
  const mainParameters = mainStatus.parameters;
  assert.ok(isRecord(mainParameters));
  assert.notEqual(mainParameters["required_status_checks"], checks);
});
