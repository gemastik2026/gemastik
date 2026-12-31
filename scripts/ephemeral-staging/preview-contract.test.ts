import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";
import {
  loadPreviewContract,
  previewPlatformOrigin,
  previewPpidOrigin,
  validatePreviewContract,
} from "./preview-contract.ts";
import { isRecord } from "./util.ts";

const CONTRACT_FILE = fileURLToPath(
  new URL("../../infra/ephemeral-staging/config/preview-contract.json", import.meta.url),
);

void test("kontrak preview v2 memakai domain lokal, port 13443, Unix socket TLS, dan owner ID tunggal", () => {
  const contract = loadPreviewContract(CONTRACT_FILE);
  assert.equal(contract.schemaVersion, 2);
  assert.equal(contract.previewDomain, "preview.localhost");
  assert.equal(contract.previewPort, 13443);
  assert.equal(contract.proxy.socketPath, "/run/user/1004/gemastik/web.sock");
  assert.deepEqual(contract.ownerActorIds, [141229114]);
  assert.equal(contract.githubPollIntervalMs, 60000);
  const prValidation = contract.requiredChecks.find((check) => check.name === "pr-validation");
  const trustedQuality = contract.requiredChecks.find(
    (check) => check.name === "trusted-quality-policy",
  );
  assert.equal(prValidation?.kind, "workflow_run");
  assert.equal(prValidation.runTitlePrefix, "Validasi PR");
  assert.equal(trustedQuality?.kind, "commit_status");
  assert.equal(trustedQuality.context, "trusted-quality-policy");
  assert.equal(trustedQuality.creatorId, 41898282);
  assert.equal(previewPlatformOrigin(contract, 142), "https://pr-142.preview.localhost:13443");
  assert.equal(previewPpidOrigin(contract, 142), "https://ppid-pr-142.preview.localhost:13443");
});

void test("kontrak preview menolak domain publik, TCP listener, owner kosong, dan field Cloudflare lama", () => {
  const raw: unknown = JSON.parse(readFileSync(CONTRACT_FILE, "utf8"));
  assert.ok(isRecord(raw));
  const base = raw;
  const baseProxy = base["proxy"];
  assert.ok(isRecord(baseProxy));
  const cases: Array<[RegExp, Record<string, unknown>]> = [
    [/schemaVersion/, { ...base, schemaVersion: 1 }],
    [/ownerActorIds/, { ...base, ownerActorIds: [] }],
    [/previewDomain/, { ...base, previewDomain: "preview.example.com" }],
    [/previewPort/, { ...base, previewPort: 8443 }],
    [/field tidak dikenal/, { ...base, cloudflareAccess: true }],
    [
      /field tidak dikenal/,
      {
        ...base,
        proxy: {
          ...baseProxy,
          listener: "127.0.0.1:8443",
        },
      },
    ],
  ];
  for (const [pattern, input] of cases) {
    assert.throws(() => validatePreviewContract(input), pattern);
  }
});
