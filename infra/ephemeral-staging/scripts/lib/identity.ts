import { fileURLToPath } from "node:url";
import {
  fail,
  isRecord,
  readJsonFile,
  requireArray,
  requireBoolean,
  requireChoice,
  requireCorrelationId,
  requirePositiveInteger,
  requireRepository,
  requireSha,
  requireString,
  deriveCorrelationId,
} from "./contracts.ts";

export const defaultRunContractFile = fileURLToPath(
  new URL("../../config/run-contract.json", import.meta.url),
);

export interface RunContract {
  schemaVersion: 1;
  repository: string;
  allowedRepositories: string[];
  allowedRepositoryIds: number[];
  ref: string;
  protectedRef: string;
  workflowPath: string;
  callerWorkflowPath: string;
  allowedEvents: string[];
  requiredInputs: Record<string, unknown>;
  requiredJobs: string[];
}

export interface RepositoryIdentity {
  repository: string;
  repositoryId: number;
}

export interface RunIdentity extends RepositoryIdentity {
  runId: number;
  runAttempt: number;
  runKey: string;
  expectedMainSha: string;
  candidateSha: string;
  correlationId: string;
  mode: "warm" | "cold";
  promotionEnabled: boolean;
  promotionRequested: boolean;
  manual: boolean;
}

export interface ActorIdentity {
  id: number;
  login: string;
}

export interface PrivilegedContextIdentity extends RepositoryIdentity {
  ref: string;
  refProtected: true;
  workflowRef: string;
  eventName: string;
  sha: string;
  expectedMainSha: string;
  actor: ActorIdentity;
  triggeringActor: ActorIdentity;
}

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

export function loadRunContract(file: string = defaultRunContractFile): RunContract {
  const raw = readJsonFile(file, "kontrak run");
  if (!isRecord(raw)) fail("Kontrak run tidak valid");
  const repository = requireRepository(raw["repository"], "contract.repository");
  const allowedRepositories = requireArray(
    raw["allowedRepositories"] ?? [repository],
    "contract.allowedRepositories",
  ).map((entry) => requireRepository(entry, "contract.allowedRepositories"));
  if (!allowedRepositories.includes(repository)) {
    fail("Repo utama kontrak tidak termasuk daftar repo yang diizinkan");
  }
  const allowedRepositoryIds = requireArray(
    raw["allowedRepositoryIds"] ?? [],
    "contract.allowedRepositoryIds",
  ).map((entry) => requirePositiveInteger(entry, "contract.allowedRepositoryIds"));
  const ref = requireString(raw["ref"] ?? "main", "contract.ref");
  const protectedRef = requireString(
    raw["protectedRef"] ?? `refs/heads/${ref}`,
    "contract.protectedRef",
  );
  if (protectedRef !== `refs/heads/${ref}`) fail("protectedRef kontrak tidak konsisten");
  const workflowPath = requireString(
    raw["workflowPath"] ?? ".github/workflows/nightly.yml",
    "contract.workflowPath",
  );
  const callerWorkflowPath = requireString(
    raw["callerWorkflowPath"] ?? workflowPath,
    "contract.callerWorkflowPath",
  );
  const allowedEvents = requireArray(
    raw["allowedEvents"] ?? ["schedule", "workflow_dispatch"],
    "contract.allowedEvents",
  ).map((entry) => requireString(entry, "contract.allowedEvents"));
  for (const event of allowedEvents) {
    if (event !== "schedule" && event !== "workflow_dispatch") {
      fail(`Event kontrak tidak diizinkan: ${event}`);
    }
  }
  const requiredJobs = requireArray(raw["requiredJobs"] ?? [], "contract.requiredJobs").map(
    (entry) => requireString(entry, "contract.requiredJobs"),
  );
  if (new Set(requiredJobs).size !== requiredJobs.length) {
    fail("Daftar job wajib kontrak duplikat");
  }
  const requiredInputsRaw = raw["requiredInputs"];
  const requiredInputs: Record<string, unknown> = isRecord(requiredInputsRaw)
    ? requiredInputsRaw
    : {};
  return {
    schemaVersion: 1,
    repository,
    allowedRepositories,
    allowedRepositoryIds,
    ref,
    protectedRef,
    workflowPath,
    callerWorkflowPath,
    allowedEvents,
    requiredInputs,
    requiredJobs,
  };
}

export function validateRepositoryIdentity(
  input: unknown,
  policy: Record<string, unknown> = {},
): RepositoryIdentity {
  const record = isRecord(input) ? input : fail("Identitas repo tidak valid");
  const repositoryObjectRaw = record["repositoryObject"];
  const repositoryObject = isRecord(repositoryObjectRaw) ? repositoryObjectRaw : undefined;
  const repository = requireRepository(
    record["repository"] ?? repositoryObject?.["fullName"],
    "repository",
  );
  const repositoryId = requirePositiveInteger(
    record["repositoryId"] ?? record["repository_id"] ?? repositoryObject?.["id"],
    "repository_id",
  );
  const expectedRepository = policy["expectedRepository"] ?? policy["repository"];
  if (expectedRepository !== undefined) {
    if (repository !== requireRepository(expectedRepository, "policy.repository")) {
      fail("Identitas repo tidak cocok dengan profil yang dipasang");
    }
  }
  const expectedRepositoryId = policy["expectedRepositoryId"] ?? policy["repositoryId"];
  if (expectedRepositoryId !== undefined && expectedRepositoryId !== null) {
    if (repositoryId !== requirePositiveInteger(expectedRepositoryId, "policy.repositoryId")) {
      fail("ID repo tidak cocok dengan profil yang dipasang");
    }
  }
  const allowedRepositories =
    policy["allowedRepositories"] ??
    (policy["repository"] !== undefined ? [policy["repository"]] : []);
  if (isUnknownArray(allowedRepositories) && allowedRepositories.length > 0) {
    const allowed = allowedRepositories.map((entry) =>
      requireRepository(
        isRecord(entry) ? (entry["fullName"] ?? entry["repository"]) : entry,
        "policy.allowedRepositories",
      ),
    );
    if (!allowed.includes(repository)) fail("Repo tidak termasuk profil yang diizinkan");
  }
  const allowedIdsRaw = policy["allowedRepositoryIds"];
  const allowedIds = isUnknownArray(allowedIdsRaw)
    ? allowedIdsRaw.filter((entry) => entry !== null && entry !== undefined)
    : [];
  if (allowedIds.length > 0) {
    const ids = allowedIds.map((entry) =>
      requirePositiveInteger(entry, "policy.allowedRepositoryIds"),
    );
    if (!ids.includes(repositoryId)) fail("ID repo tidak termasuk profil yang diizinkan");
  }
  return { repository, repositoryId };
}

export function validateRunIdentity(
  input: unknown,
  policy: Record<string, unknown> = {},
): RunIdentity {
  const record = isRecord(input) ? input : fail("Identitas run tidak valid");
  if (
    record["publicWorkflowRunId"] !== undefined ||
    record["publicRunAttempt"] !== undefined ||
    record["public_workflow_run_id"] !== undefined
  ) {
    fail("Kontrak dua run lama tidak didukung");
  }
  const repositoryIdentity = validateRepositoryIdentity(record, policy);
  const runId = requirePositiveInteger(record["runId"] ?? record["run_id"], "run_id");
  const runAttempt = requirePositiveInteger(
    record["runAttempt"] ?? record["run_attempt"],
    "run_attempt",
  );
  const expectedMainSha = requireSha(
    record["expectedMainSha"] ??
      record["mainSha"] ??
      record["expected_main_sha"] ??
      record["main_sha"],
    "expected_main_sha",
  );
  const candidateSha = requireSha(
    record["candidateSha"] ??
      record["candidate_sha"] ??
      record["stagingSha"] ??
      record["staging_sha"],
    "candidate_sha",
  );
  const mode = requireChoice(record["mode"] ?? "warm", ["warm", "cold"], "mode");
  const promotionRequested = record["promotionEnabled"] ?? record["promotion_enabled"];
  const promotion = requireBoolean(
    promotionRequested === undefined || promotionRequested === "" ? false : promotionRequested,
    "promotion_enabled",
  );
  const manual = requireBoolean(
    record["manual"] === undefined || record["manual"] === "" ? false : record["manual"],
    "manual",
  );
  const derivedCorrelation = deriveCorrelationId({
    repository: repositoryIdentity.repository,
    repositoryId: repositoryIdentity.repositoryId,
    runId,
    runAttempt,
  });
  const suppliedCorrelation: unknown = record["correlationId"] ?? record["correlation_id"];
  if (
    suppliedCorrelation !== undefined &&
    suppliedCorrelation !== null &&
    suppliedCorrelation !== ""
  ) {
    const correlation = requireCorrelationId(suppliedCorrelation);
    if (correlation !== derivedCorrelation) {
      fail("correlation_id tidak cocok dengan identitas repo, run, dan percobaan");
    }
  }
  return {
    repository: repositoryIdentity.repository,
    repositoryId: repositoryIdentity.repositoryId,
    runId,
    runAttempt,
    runKey: `${String(runId)}-${String(runAttempt)}`,
    expectedMainSha,
    candidateSha,
    correlationId: derivedCorrelation,
    mode,
    promotionEnabled: promotion,
    promotionRequested: promotion,
    manual,
  };
}

function firstDefined(record: Record<string, unknown>, keys: readonly string[]): unknown {
  for (const key of keys) {
    if (record[key] !== undefined) return record[key];
  }
  return undefined;
}

function validateActor(actorInput: unknown, label: string): ActorIdentity {
  if (isRecord(actorInput)) {
    const id = requirePositiveInteger(
      firstDefined(actorInput, ["id", "actorId", "actor_id"]),
      `${label}.id`,
    );
    const login = requireString(
      firstDefined(actorInput, ["login", "actorLogin", "actor_login"]),
      `${label}.login`,
    );
    return { id, login };
  }
  fail(`${label} tidak tersedia`);
}

export function validatePrivilegedContext(
  contextInput: unknown,
  policyInput: unknown = {},
): PrivilegedContextIdentity {
  const context = isRecord(contextInput) ? contextInput : fail("Konteks workflow tidak valid");
  const policy = isRecord(policyInput) ? policyInput : {};
  const contractRaw = policy["contract"];
  if (contractRaw !== undefined && contractRaw !== null && !isRecord(contractRaw)) {
    fail("Kontrak kebijakan tidak valid");
  }
  const contract = isRecord(contractRaw) ? contractRaw : null;
  const repositoryValue = firstDefined(context, ["repository", "repositoryFullName"]);
  const repositoryIdValue = firstDefined(context, ["repositoryId", "repository_id"]);
  const repositoryIdentity = validateRepositoryIdentity(
    {
      repository: isRecord(repositoryValue)
        ? firstDefined(repositoryValue, ["fullName", "full_name", "name"])
        : repositoryValue,
      repositoryId: isRecord(repositoryValue)
        ? firstDefined(repositoryValue, ["id"])
        : repositoryIdValue,
    },
    {
      ...(contract
        ? {
            allowedRepositories: contract["allowedRepositories"],
            allowedRepositoryIds: contract["allowedRepositoryIds"],
          }
        : {}),
      ...(policy["expectedRepository"] !== undefined
        ? { expectedRepository: policy["expectedRepository"] }
        : {}),
      ...(policy["expectedRepositoryId"] !== undefined
        ? { expectedRepositoryId: policy["expectedRepositoryId"] }
        : {}),
      ...(policy["allowedRepositories"] !== undefined
        ? { allowedRepositories: policy["allowedRepositories"] }
        : {}),
      ...(policy["allowedRepositoryIds"] !== undefined
        ? { allowedRepositoryIds: policy["allowedRepositoryIds"] }
        : {}),
    },
  );
  const expectedMainSha = requireSha(
    firstDefined(context, ["expectedMainSha", "mainSha", "expected_main_sha", "main_sha"]),
    "expected_main_sha",
  );
  const sha = requireSha(
    context["sha"] ?? context["githubSha"] ?? context["github_sha"],
    "github.sha",
  );
  if (sha !== expectedMainSha) fail("github.sha wajib sama dengan M (main_sha)");
  const ref = requireString(
    context["ref"] ?? context["githubRef"] ?? context["github_ref"],
    "github.ref",
  );
  const protectedRef = requireString(
    contract?.["protectedRef"] ?? "refs/heads/main",
    "contract.protectedRef",
  );
  if (ref !== protectedRef) fail("Konteks wajib berasal dari refs/heads/main");
  const refProtected = requireBoolean(
    firstDefined(context, ["refProtected", "ref_protected", "githubRefProtected"]),
    "github.ref_protected",
  );
  if (!refProtected) fail("Ref workflow wajib terlindungi");
  const workflowRef = requireString(
    firstDefined(context, ["workflowRef", "workflow_ref", "githubWorkflowRef"]),
    "github.workflow_ref",
  );
  const callerWorkflowPath = requireString(
    contract?.["callerWorkflowPath"] ?? ".github/workflows/nightly.yml",
    "contract.callerWorkflowPath",
  );
  const expectedWorkflowRef = `${repositoryIdentity.repository}/${callerWorkflowPath}@${protectedRef}`;
  if (workflowRef !== expectedWorkflowRef) {
    fail("workflow_ref wajib menunjuk pemanggil nightly.yml@refs/heads/main");
  }
  const eventName = requireString(
    firstDefined(context, ["eventName", "event_name", "event", "githubEventName"]),
    "github.event_name",
  );
  const allowedEvents = requireArray(
    contract?.["allowedEvents"] ?? ["schedule", "workflow_dispatch"],
    "contract.allowedEvents",
  ).map((entry) => requireString(entry, "contract.allowedEvents"));
  if (!allowedEvents.includes(eventName)) {
    fail(`Event workflow tidak diizinkan: ${eventName}`);
  }
  if (eventName === "pull_request" || eventName === "pull_request_target") {
    fail("Event pull request tidak boleh menjalankan job berhak istimewa");
  }
  if (firstDefined(context, ["fork", "isFork"]) === true) fail("Fork ditolak");
  const headRepository = firstDefined(context, ["headRepository", "head_repository"]);
  if (headRepository !== undefined && headRepository !== null) {
    const headName = isRecord(headRepository)
      ? firstDefined(headRepository, ["fullName", "full_name", "name"])
      : headRepository;
    if (headName !== undefined && headName !== null) {
      if (requireRepository(headName, "head_repository") !== repositoryIdentity.repository) {
        fail("Head repo harus sama dengan repo target");
      }
    }
    if (isRecord(headRepository) && headRepository["id"] !== undefined) {
      if (
        requirePositiveInteger(headRepository["id"], "head_repository.id") !==
        repositoryIdentity.repositoryId
      ) {
        fail("ID head repo harus sama dengan ID repo target");
      }
    }
  }
  const pullRequest = firstDefined(context, ["pullRequest", "pull_request"]);
  if (pullRequest !== undefined && pullRequest !== null) {
    fail("Pull request tidak boleh menjalankan job berhak istimewa");
  }
  const headRef = firstDefined(context, ["headRef", "head_ref"]);
  if (headRef !== undefined && headRef !== null && headRef !== "" && headRef !== "main") {
    fail("head_ref tidak sah untuk refs/heads/main");
  }
  const actorRaw =
    context["actor"] !== undefined
      ? context["actor"]
      : context["actorId"] !== undefined
        ? { id: context["actorId"], login: context["actorLogin"] ?? context["actor_login"] }
        : undefined;
  const actor = validateActor(actorRaw, "actor");
  const triggeringRaw = firstDefined(context, ["triggeringActor", "triggering_actor"]);
  const triggeringActor =
    triggeringRaw !== undefined && triggeringRaw !== null
      ? validateActor(triggeringRaw, "triggering_actor")
      : actor;
  const allowedActorIds = requireArray(policy["allowedActorIds"] ?? [], "allowedActorIds").map(
    (entry) => requirePositiveInteger(entry, "allowedActorIds"),
  );
  const allowedActorLogins = requireArray(
    policy["allowedActorLogins"] ?? [],
    "allowedActorLogins",
  ).map((entry) => requireString(entry, "allowedActorLogins"));
  if (allowedActorIds.length > 0) {
    if (!allowedActorIds.includes(actor.id) || !allowedActorIds.includes(triggeringActor.id)) {
      fail("Aktor tidak diizinkan menjalankan job berhak istimewa");
    }
  }
  if (allowedActorLogins.length > 0) {
    if (
      !allowedActorLogins.includes(actor.login) ||
      !allowedActorLogins.includes(triggeringActor.login)
    ) {
      fail("Login aktor tidak diizinkan menjalankan job berhak istimewa");
    }
  }
  return {
    repository: repositoryIdentity.repository,
    repositoryId: repositoryIdentity.repositoryId,
    ref,
    refProtected: true,
    workflowRef,
    eventName,
    sha,
    expectedMainSha,
    actor,
    triggeringActor,
  };
}
