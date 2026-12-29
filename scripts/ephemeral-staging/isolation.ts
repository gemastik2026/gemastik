import { canonicalJson, isRecord, isUnknownArray, randomToken } from "./util.ts";

export interface ValidationResult {
  ok: boolean;
  errors: string[];
}

export class IsolationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "IsolationError";
  }
}

export interface JitReceiverNetwork {
  mode: "isolated-egress";
  productionLan: boolean;
  hostNetwork: boolean;
  hostControl: boolean;
  allowedEgress: string[];
}

export interface JitReceiverControlChannel {
  mode: "result-only";
  shell: boolean;
  forwarding: boolean;
  hostSocket: boolean;
}

export interface JitReceiverVmSpec {
  schemaVersion: 1;
  kind: "jit-receiver-vm";
  runId: string;
  runAttempt: string;
  runKey: string;
  vmName: string;
  runnerLabel: string;
  nonce: string;
  disposable: true;
  gpuDevices: string[];
  gpuPassthrough: boolean;
  hostMounts: string[];
  cacheMounts: string[];
  appCredentials: string[];
  dockerSocket: boolean;
  privileged: boolean;
  network: JitReceiverNetwork;
  controlChannel: JitReceiverControlChannel;
}

export interface GpuRuntimeNetwork {
  name: string;
  productionLan: boolean;
  hostNetwork: boolean;
}

export interface GpuRuntimeSpec {
  schemaVersion: 1;
  kind: "gpu-runtime";
  runId: string;
  runAttempt: string;
  runKey: string;
  runtimeName: string;
  nonce: string;
  rootless: boolean;
  hostDockerSocket: boolean;
  gpuDevices: string[];
  network: GpuRuntimeNetwork;
  stagingOnly: boolean;
  permanentCredentials: string[];
  hostMounts: string[];
  readOnlyCacheMounts: string[];
}

export interface ReceiverVmHandle {
  vmName: string;
  vmId: string;
  runnerLabel: string;
  nonce: string;
}

export interface JitIsolationProof {
  schemaVersion: 1;
  runKey: string;
  receiver: JitReceiverVmSpec;
  gpuRuntime: GpuRuntimeSpec;
  observedReceiver: unknown;
  isolationVerified: boolean;
  verifiedAt: string;
}

export interface RunnerVmController {
  provisionReceiverVm(spec: JitReceiverVmSpec): ReceiverVmHandle;
  observeReceiverVm(handle: ReceiverVmHandle): unknown;
  deliverJitConfigOnce(handle: ReceiverVmHandle, encodedJitConfig: string): void;
  destroyReceiverVm(handle: ReceiverVmHandle): ValidationResult;
  removeJitRegistration?(runnerId: number): ValidationResult;
}

const RUN_ID_PATTERN = /^[1-9][0-9]*$/;
const NONCE_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;
const RUNNER_LABEL_PATTERN = /^gemastik-ephemeral-[1-9][0-9]*-[1-9][0-9]*-[A-Za-z0-9_-]{8,64}$/;
const RESOURCE_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const FORBIDDEN_REMOTE_NAME = /^(?:localhost|.*\.local|.*\.internal)$/i;
const FORBIDDEN_STRING_PATTERNS = [
  /docker\.sock/i,
  /\/\.ssh(?:\/|$)/i,
  /BEGIN [A-Z ]*PRIVATE KEY/,
  /\b(?:ssh-rsa|ssh-ed25519)\b/,
];

function isAllowedGithubEgress(host: string): boolean {
  const normalized = host.trim().toLowerCase();
  if (!normalized || normalized.includes("/") || normalized.includes("@")) return false;
  if (FORBIDDEN_REMOTE_NAME.test(normalized)) return false;
  if (
    normalized === "github.com" ||
    normalized === "api.github.com" ||
    normalized === "codeload.github.com"
  ) {
    return true;
  }
  return (
    normalized.endsWith(".githubusercontent.com") ||
    normalized.endsWith(".actions.githubusercontent.com")
  );
}

function collectForbiddenStrings(value: unknown, trail: string, errors: string[]): void {
  if (typeof value === "string") {
    for (const pattern of FORBIDDEN_STRING_PATTERNS) {
      if (pattern.test(value)) {
        errors.push(`Nilai terlarang pada ${trail}`);
        return;
      }
    }
    return;
  }
  if (isUnknownArray(value)) {
    value.forEach((item, index) => {
      collectForbiddenStrings(item, `${trail}[${String(index)}]`, errors);
    });
    return;
  }
  if (isRecord(value)) {
    for (const [key, entry] of Object.entries(value)) {
      collectForbiddenStrings(entry, trail ? `${trail}.${key}` : key, errors);
    }
  }
}

function validateRunFields(
  raw: Record<string, unknown>,
  label: string,
  errors: string[],
): { runId: string; runAttempt: string; runKey: string } | null {
  const runId = typeof raw["runId"] === "string" ? raw["runId"] : "";
  const runAttempt = typeof raw["runAttempt"] === "string" ? raw["runAttempt"] : "";
  const runKey = typeof raw["runKey"] === "string" ? raw["runKey"] : "";
  if (!RUN_ID_PATTERN.test(runId)) errors.push(`${label}.runId tidak valid`);
  if (!RUN_ID_PATTERN.test(runAttempt)) errors.push(`${label}.runAttempt tidak valid`);
  if (runKey !== `${runId}-${runAttempt}` || !runKey) {
    errors.push(`${label}.runKey tidak konsisten dengan runId-runAttempt`);
  }
  return runId && runAttempt ? { runId, runAttempt, runKey } : null;
}

function stringArray(value: unknown, label: string, errors: string[]): string[] {
  if (!isUnknownArray(value) || value.some((entry) => typeof entry !== "string")) {
    errors.push(`${label} harus berupa daftar string`);
    return [];
  }
  return value.filter((entry): entry is string => typeof entry === "string");
}

export function validateJitReceiverVmSpec(input: unknown): ValidationResult {
  const errors: string[] = [];
  if (!isRecord(input))
    return { ok: false, errors: ["Spesifikasi VM penerima JIT harus berupa object"] };
  const spec = input;
  if (spec["schemaVersion"] !== 1) errors.push("schemaVersion VM penerima JIT harus 1");
  if (spec["kind"] !== "jit-receiver-vm") errors.push("kind VM penerima JIT tidak dikenal");
  const run = validateRunFields(spec, "receiver", errors);
  collectForbiddenStrings(spec, "receiver", errors);

  const vmName = typeof spec["vmName"] === "string" ? spec["vmName"] : "";
  const runnerLabel = typeof spec["runnerLabel"] === "string" ? spec["runnerLabel"] : "";
  const nonce = typeof spec["nonce"] === "string" ? spec["nonce"] : "";
  if (!RESOURCE_NAME_PATTERN.test(vmName)) errors.push("receiver.vmName tidak valid");
  if (!NONCE_PATTERN.test(nonce)) errors.push("receiver.nonce tidak valid");
  if (!RUNNER_LABEL_PATTERN.test(runnerLabel)) {
    errors.push("receiver.runnerLabel harus berupa label unik per percobaan");
  }
  if (run) {
    if (!vmName.includes(run.runKey) || !vmName.includes(nonce)) {
      errors.push("receiver.vmName harus memuat runKey dan nonce unik");
    }
    if (!runnerLabel.includes(run.runKey) || !runnerLabel.includes(nonce)) {
      errors.push("receiver.runnerLabel harus memuat runKey dan nonce unik");
    }
  }
  if (spec["disposable"] !== true) errors.push("VM penerima JIT wajib disposable");
  if (spec["gpuPassthrough"] !== false)
    errors.push("VM penerima JIT tidak boleh memiliki passthrough GPU");
  for (const field of ["gpuDevices", "hostMounts", "cacheMounts", "appCredentials"] as const) {
    const items = stringArray(spec[field], `receiver.${field}`, errors);
    if (items.length > 0) errors.push(`receiver.${field} harus kosong`);
  }
  if (spec["dockerSocket"] !== false)
    errors.push("VM penerima JIT tidak boleh memiliki socket Docker host");
  if (spec["privileged"] !== false) errors.push("VM penerima JIT tidak boleh privileged");

  const network = isRecord(spec["network"]) ? spec["network"] : null;
  if (!network) {
    errors.push("receiver.network wajib diisi");
  } else {
    if (network["mode"] !== "isolated-egress") {
      errors.push("receiver.network.mode harus isolated-egress");
    }
    for (const field of ["productionLan", "hostNetwork", "hostControl"] as const) {
      if (network[field] !== false) errors.push(`receiver.network.${field} harus false`);
    }
    const egress = stringArray(network["allowedEgress"], "receiver.network.allowedEgress", errors);
    if (egress.length === 0) errors.push("receiver.network.allowedEgress wajib dibatasi");
    if (new Set(egress).size !== egress.length)
      errors.push("receiver.network.allowedEgress duplikat");
    for (const host of egress) {
      if (!isAllowedGithubEgress(host)) {
        errors.push(`Egress VM penerima JIT tidak diizinkan: ${host}`);
      }
    }
  }
  const channel = isRecord(spec["controlChannel"]) ? spec["controlChannel"] : null;
  if (!channel) {
    errors.push("receiver.controlChannel wajib diisi");
  } else {
    if (channel["mode"] !== "result-only") errors.push("Kanal penerima JIT harus result-only");
    for (const field of ["shell", "forwarding", "hostSocket"] as const) {
      if (channel[field] !== false) errors.push(`receiver.controlChannel.${field} harus false`);
    }
  }
  return { ok: errors.length === 0, errors: [...new Set(errors)] };
}

export function validateGpuRuntimeSpec(input: unknown): ValidationResult {
  const errors: string[] = [];
  if (!isRecord(input))
    return { ok: false, errors: ["Spesifikasi runtime GPU harus berupa object"] };
  const spec = input;
  if (spec["schemaVersion"] !== 1) errors.push("schemaVersion runtime GPU harus 1");
  if (spec["kind"] !== "gpu-runtime") errors.push("kind runtime GPU tidak dikenal");
  const run = validateRunFields(spec, "gpuRuntime", errors);
  collectForbiddenStrings(spec, "gpuRuntime", errors);

  const runtimeName = typeof spec["runtimeName"] === "string" ? spec["runtimeName"] : "";
  const nonce = typeof spec["nonce"] === "string" ? spec["nonce"] : "";
  if (!RESOURCE_NAME_PATTERN.test(runtimeName)) errors.push("gpuRuntime.runtimeName tidak valid");
  if (!NONCE_PATTERN.test(nonce)) errors.push("gpuRuntime.nonce tidak valid");
  if (run && (!runtimeName.includes(run.runKey) || !runtimeName.includes(nonce))) {
    errors.push("gpuRuntime.runtimeName harus memuat runKey dan nonce unik");
  }
  if (spec["rootless"] !== true) errors.push("Runtime GPU wajib Docker rootless");
  if (spec["hostDockerSocket"] !== false)
    errors.push("Runtime GPU tidak boleh memakai socket Docker host");
  if (spec["stagingOnly"] !== true) errors.push("Runtime GPU wajib staging-only");
  const gpus = stringArray(spec["gpuDevices"], "gpuRuntime.gpuDevices", errors);
  if (gpus.length === 0) errors.push("Runtime GPU wajib memetakan perangkat eksplisit");
  if (new Set(gpus).size !== gpus.length) errors.push("gpuRuntime.gpuDevices duplikat");
  for (const gpu of gpus) {
    if (!gpu.trim() || /^(?:all|any|\*)$/i.test(gpu) || gpu.includes(",") || gpu.includes(" ")) {
      errors.push(`Pemetaan GPU runtime tidak eksplisit: ${gpu}`);
    }
  }
  for (const field of ["permanentCredentials", "hostMounts"] as const) {
    const items = stringArray(spec[field], `gpuRuntime.${field}`, errors);
    if (items.length > 0) errors.push(`gpuRuntime.${field} harus kosong`);
  }
  stringArray(spec["readOnlyCacheMounts"], "gpuRuntime.readOnlyCacheMounts", errors);
  const network = isRecord(spec["network"]) ? spec["network"] : null;
  if (!network) {
    errors.push("gpuRuntime.network wajib diisi");
  } else {
    const name = typeof network["name"] === "string" ? network["name"] : "";
    if (!RESOURCE_NAME_PATTERN.test(name) || (run && !name.includes(run.runKey))) {
      errors.push("Nama jaringan runtime GPU harus unik dan memuat runKey");
    }
    if (network["productionLan"] !== false)
      errors.push("gpuRuntime.network.productionLan harus false");
    if (network["hostNetwork"] !== false) errors.push("gpuRuntime.network.hostNetwork harus false");
  }
  return { ok: errors.length === 0, errors: [...new Set(errors)] };
}

export function validateIsolationPair(
  receiverInput: unknown,
  gpuRuntimeInput: unknown,
): ValidationResult {
  const receiverResult = validateJitReceiverVmSpec(receiverInput);
  const gpuResult = validateGpuRuntimeSpec(gpuRuntimeInput);
  const errors = [
    ...receiverResult.errors.map((error) => `Penerima: ${error}`),
    ...gpuResult.errors.map((error) => `Runtime GPU: ${error}`),
  ];
  if (receiverResult.ok && gpuResult.ok && isRecord(receiverInput) && isRecord(gpuRuntimeInput)) {
    const receiver = receiverInput;
    const gpu = gpuRuntimeInput;
    if (receiver["vmName"] === gpu["runtimeName"]) {
      errors.push("VM penerima JIT dan runtime GPU tidak boleh berbagi nama");
    }
    if (receiver["nonce"] === gpu["nonce"]) {
      errors.push("VM penerima JIT dan runtime GPU tidak boleh berbagi nonce");
    }
    const receiverNetwork = isRecord(receiver["network"]) ? receiver["network"] : {};
    const gpuNetwork = isRecord(gpu["network"]) ? gpu["network"] : {};
    if (receiverNetwork["mode"] === gpuNetwork["name"]) {
      errors.push("VM penerima JIT dan runtime GPU tidak boleh berbagi jaringan");
    }
    if (receiver["runKey"] !== gpu["runKey"]) {
      errors.push("VM penerima JIT dan runtime GPU berasal dari run berbeda");
    }
    const receiverGpus = isUnknownArray(receiver["gpuDevices"]) ? receiver["gpuDevices"] : [];
    if (receiverGpus.length > 0) {
      errors.push("VM penerima JIT tidak boleh menerima GPU");
    }
  }
  return { ok: errors.length === 0, errors: [...new Set(errors)] };
}

export function buildJitReceiverVmSpec(options: {
  runId: string;
  runAttempt: string;
  nonce?: string | undefined;
  allowedEgress?: string[] | undefined;
}): JitReceiverVmSpec {
  const nonce = options.nonce ?? randomToken(12);
  const runKey = `${options.runId}-${options.runAttempt}`;
  const safeRunKey = runKey.replace(/[^A-Za-z0-9_-]/g, "-");
  const safeNonce = nonce.replace(/[^A-Za-z0-9_-]/g, "-");
  return {
    schemaVersion: 1,
    kind: "jit-receiver-vm",
    runId: options.runId,
    runAttempt: options.runAttempt,
    runKey: safeRunKey,
    vmName: `gemastik-jit-${safeRunKey}-${safeNonce}`,
    runnerLabel: `gemastik-ephemeral-${safeRunKey}-${safeNonce}`,
    nonce: safeNonce,
    disposable: true,
    gpuDevices: [],
    gpuPassthrough: false,
    hostMounts: [],
    cacheMounts: [],
    appCredentials: [],
    dockerSocket: false,
    privileged: false,
    network: {
      mode: "isolated-egress",
      productionLan: false,
      hostNetwork: false,
      hostControl: false,
      allowedEgress: options.allowedEgress ?? [
        "github.com",
        "api.github.com",
        "codeload.github.com",
        "objects.githubusercontent.com",
      ],
    },
    controlChannel: {
      mode: "result-only",
      shell: false,
      forwarding: false,
      hostSocket: false,
    },
  };
}

export function buildGpuRuntimeSpec(options: {
  runId: string;
  runAttempt: string;
  gpuDevices: string[];
  nonce?: string | undefined;
  readOnlyCacheMounts?: string[] | undefined;
}): GpuRuntimeSpec {
  const nonce = options.nonce ?? randomToken(12);
  const runKey = `${options.runId}-${options.runAttempt}`;
  const safeRunKey = runKey.replace(/[^A-Za-z0-9_-]/g, "-");
  const safeNonce = nonce.replace(/[^A-Za-z0-9_-]/g, "-");
  return {
    schemaVersion: 1,
    kind: "gpu-runtime",
    runId: options.runId,
    runAttempt: options.runAttempt,
    runKey: safeRunKey,
    runtimeName: `gemastik-gpu-${safeRunKey}-${safeNonce}`,
    nonce: safeNonce,
    rootless: true,
    hostDockerSocket: false,
    gpuDevices: [...options.gpuDevices],
    network: {
      name: `gemastik-${safeRunKey}-staging`,
      productionLan: false,
      hostNetwork: false,
    },
    stagingOnly: true,
    permanentCredentials: [],
    hostMounts: [],
    readOnlyCacheMounts: [...(options.readOnlyCacheMounts ?? [])],
  };
}

export function verifyObservedReceiverVm(options: {
  handle: ReceiverVmHandle;
  spec: JitReceiverVmSpec;
  observed: unknown;
}): ValidationResult {
  const errors: string[] = [];
  const handle = options.handle;
  if (handle.vmName !== options.spec.vmName)
    errors.push("Nama VM penerima tidak cocok dengan spesifikasi");
  if (handle.runnerLabel !== options.spec.runnerLabel) {
    errors.push("Label runner VM penerima tidak cocok dengan spesifikasi");
  }
  if (handle.nonce !== options.spec.nonce)
    errors.push("Nonce VM penerima tidak cocok dengan spesifikasi");
  if (!handle.vmId.trim()) errors.push("ID VM penerima kosong");
  const observedResult = validateJitReceiverVmSpec(options.observed);
  if (!observedResult.ok) {
    errors.push(...observedResult.errors.map((error) => `Observasi: ${error}`));
  } else if (isRecord(options.observed)) {
    const observed = options.observed;
    for (const field of [
      "vmName",
      "runnerLabel",
      "nonce",
      "runId",
      "runAttempt",
      "runKey",
    ] as const) {
      if (observed[field] !== options.spec[field]) {
        errors.push(`Observasi VM penerima tidak cocok pada ${field}`);
      }
    }
    if (
      canonicalJson(observed["network"]) !== canonicalJson(options.spec.network) ||
      canonicalJson(observed["controlChannel"]) !== canonicalJson(options.spec.controlChannel)
    ) {
      errors.push("Jaringan atau kanal kontrol VM penerima berbeda dari spesifikasi");
    }
  }
  return { ok: errors.length === 0, errors: [...new Set(errors)] };
}

export function createJitReceiverVm(
  controller: RunnerVmController,
  spec: JitReceiverVmSpec,
  encodedJitConfig: string,
): { handle: ReceiverVmHandle; observed: unknown } {
  const specValidation = validateJitReceiverVmSpec(spec);
  if (!specValidation.ok) throw new IsolationError(specValidation.errors.join("; "));
  if (!encodedJitConfig.trim() || /\s/.test(encodedJitConfig)) {
    throw new IsolationError("Konfigurasi JIT tidak valid untuk kanal sekali pakai");
  }
  const handle = controller.provisionReceiverVm(spec);
  try {
    const observedRaw = controller.observeReceiverVm(handle);
    const verification = verifyObservedReceiverVm({ handle, spec, observed: observedRaw });
    if (!verification.ok) throw new IsolationError(verification.errors.join("; "));
    if (!isRecord(observedRaw)) throw new IsolationError("Observasi VM penerima tidak valid");
    controller.deliverJitConfigOnce(handle, encodedJitConfig);
    return { handle, observed: observedRaw };
  } catch (error) {
    const destroyed = controller.destroyReceiverVm(handle);
    const suffix = destroyed.ok ? "" : `; pemusnahan VM gagal: ${destroyed.errors.join("; ")}`;
    throw new IsolationError(`${error instanceof Error ? error.message : String(error)}${suffix}`);
  }
}

export function createIsolationProof(
  receiver: JitReceiverVmSpec,
  gpuRuntime: GpuRuntimeSpec,
  observedReceiver: unknown,
  isolationVerified: boolean,
  now: () => Date = () => new Date(),
): JitIsolationProof {
  return {
    schemaVersion: 1,
    runKey: receiver.runKey,
    receiver,
    gpuRuntime,
    observedReceiver,
    isolationVerified,
    verifiedAt: now().toISOString(),
  };
}

export function validateJitIsolationProof(input: unknown): ValidationResult {
  if (!isRecord(input)) return { ok: false, errors: ["Bukti isolasi JIT harus berupa object"] };
  const errors: string[] = [];
  if (input["schemaVersion"] !== 1) errors.push("schemaVersion bukti isolasi JIT harus 1");
  if (input["isolationVerified"] !== true) errors.push("Isolasi VM penerima JIT belum terbukti");
  if (typeof input["verifiedAt"] !== "string" || Number.isNaN(Date.parse(input["verifiedAt"]))) {
    errors.push("Waktu verifikasi isolasi JIT tidak valid");
  }
  const pair = validateIsolationPair(input["receiver"], input["gpuRuntime"]);
  if (!pair.ok) errors.push(...pair.errors);
  const observed = validateJitReceiverVmSpec(input["observedReceiver"]);
  if (!observed.ok) errors.push(...observed.errors.map((error) => `Observasi: ${error}`));
  if (isRecord(input["receiver"]) && isRecord(input["observedReceiver"])) {
    for (const field of ["vmName", "runnerLabel", "nonce", "runKey"] as const) {
      if (input["receiver"][field] !== input["observedReceiver"][field]) {
        errors.push(`Observasi bukti isolasi tidak cocok pada ${field}`);
      }
    }
  }
  if (isRecord(input["receiver"]) && input["runKey"] !== input["receiver"]["runKey"]) {
    errors.push("runKey bukti isolasi JIT tidak cocok");
  }
  return { ok: errors.length === 0, errors: [...new Set(errors)] };
}
