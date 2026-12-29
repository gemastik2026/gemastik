import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { isBrokerLauncherAdapter, isBrokerSupervisorAdapter } from "./broker-adapters.ts";
import type { BrokerLauncherAdapter, BrokerSupervisorAdapter } from "./broker-adapters.ts";
import { loadBrokerConfig, resolveBrokerSigningKey } from "./broker-config.ts";
import type { BrokerConfig } from "./broker-config.ts";
import {
  collectBrokerStagingEvidence,
  finalizeBroker,
  launchJitRunner,
  provisionBroker,
} from "./broker-commands.ts";
import { BrokerError, readBrokerRequest } from "./broker-request.ts";
import type {
  BrokerAction,
  FinalizeRequest,
  LaunchJitRunnerRequest,
  ProvisionRequest,
  StagingEvidenceRequest,
} from "./broker-request.ts";
import { isRecord } from "./util.ts";

interface BrokerCommandDefinition {
  action: BrokerAction;
}

const COMMANDS: Record<string, BrokerCommandDefinition> = {
  "staging-broker": { action: "provision" },
  "jit-launcher": { action: "launch-jit-runner" },
  "staging-evidence": { action: "staging-evidence" },
  "staging-finalizer": { action: "finalize" },
};

type BrokerCommandName = keyof typeof COMMANDS;

function isBrokerCommandName(value: string): value is BrokerCommandName {
  return Object.hasOwn(COMMANDS, value);
}

type AdapterFactory = (input: { config: BrokerConfig; env: NodeJS.ProcessEnv }) => unknown;

function isAdapterFactory(value: unknown): value is AdapterFactory {
  return typeof value === "function";
}

async function loadAdapterModule(
  config: BrokerConfig,
  env: NodeJS.ProcessEnv,
): Promise<{ launcher: BrokerLauncherAdapter; supervisor: BrokerSupervisorAdapter }> {
  let loaded: unknown;
  try {
    loaded = await import(pathToFileURL(config.adapterModule).href);
  } catch (error) {
    throw new BrokerError(
      `Modul adapter broker tidak dapat dimuat: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const factory = isRecord(loaded) ? loaded["createBrokerAdapter"] : undefined;
  if (!isAdapterFactory(factory)) {
    throw new BrokerError("Modul adapter broker wajib mengekspor createBrokerAdapter");
  }
  let adapters: unknown;
  try {
    adapters = await Promise.resolve(factory({ config, env }));
  } catch (error) {
    throw new BrokerError(
      `Pembuatan adapter broker gagal: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!isRecord(adapters)) {
    throw new BrokerError("Adapter broker wajib mengembalikan launcher dan supervisor");
  }
  const launcher = adapters["launcher"];
  const supervisor = adapters["supervisor"];
  if (!isBrokerLauncherAdapter(launcher) || !isBrokerSupervisorAdapter(supervisor)) {
    throw new BrokerError("Kontrak adapter launcher atau supervisor broker tidak valid");
  }
  return { launcher, supervisor };
}

export interface BrokerCliStreams {
  stdin: AsyncIterable<Buffer | string>;
  stdout: { write(text: string): void };
  stderr: { write(text: string): void };
  env: NodeJS.ProcessEnv;
  loadConfig?: ((file: string) => BrokerConfig) | undefined;
  loadAdapters?:
    | ((
        config: BrokerConfig,
        env: NodeJS.ProcessEnv,
      ) => Promise<{ launcher: BrokerLauncherAdapter; supervisor: BrokerSupervisorAdapter }>)
    | undefined;
}

function writeJson(stream: { write(text: string): void }, value: unknown): void {
  stream.write(`${JSON.stringify(value, null, 2)}\n`);
}

async function dispatchCommand(
  command: keyof typeof COMMANDS,
  request: ProvisionRequest | LaunchJitRunnerRequest | StagingEvidenceRequest | FinalizeRequest,
  context: {
    config: BrokerConfig;
    signingKey: string;
    launcher: BrokerLauncherAdapter;
    supervisor: BrokerSupervisorAdapter;
  },
): Promise<{ output: unknown; exitCode: number }> {
  if (command === "staging-broker") {
    if (request.action !== "provision") throw new BrokerError("Aksi tidak cocok");
    return {
      output: await provisionBroker(request, context),
      exitCode: 0,
    };
  }
  if (command === "jit-launcher") {
    if (request.action !== "launch-jit-runner") throw new BrokerError("Aksi tidak cocok");
    return {
      output: await launchJitRunner(request, context),
      exitCode: 0,
    };
  }
  if (command === "staging-evidence") {
    if (request.action !== "staging-evidence") throw new BrokerError("Aksi tidak cocok");
    return {
      output: await collectBrokerStagingEvidence(request, context),
      exitCode: 0,
    };
  }
  if (request.action !== "finalize") throw new BrokerError("Aksi tidak cocok");
  const result = await finalizeBroker(request, context);
  return { output: result.evidence, exitCode: result.exitCode };
}

export async function runBrokerCli(
  argv: readonly string[],
  streams: BrokerCliStreams,
): Promise<number> {
  const commandName = argv[0];
  if (!commandName || !isBrokerCommandName(commandName)) {
    streams.stderr.write(
      `[broker] Perintah tidak dikenal. Gunakan: ${Object.keys(COMMANDS).join(", ")}\n`,
    );
    return 2;
  }
  if (argv.length > 1) {
    streams.stderr.write("[broker] Argumen tambahan tidak diizinkan\n");
    return 2;
  }
  const command = commandName;
  const definition = COMMANDS[command];
  if (!definition) return 2;
  try {
    const configPath = streams.env["GEMASTIK_BROKER_CONFIG"];
    if (typeof configPath !== "string" || configPath.length === 0) {
      throw new BrokerError("Variabel GEMASTIK_BROKER_CONFIG wajib diisi");
    }
    const loadConfig = streams.loadConfig ?? loadBrokerConfig;
    const config = loadConfig(path.resolve(configPath));
    const signingKey = resolveBrokerSigningKey(config, streams.env);
    const adapters = streams.loadAdapters
      ? await streams.loadAdapters(config, streams.env)
      : await loadAdapterModule(config, streams.env);
    if (
      !isBrokerLauncherAdapter(adapters.launcher) ||
      !isBrokerSupervisorAdapter(adapters.supervisor)
    ) {
      throw new BrokerError("Kontrak adapter broker tidak valid");
    }
    const request = await readBrokerRequest(
      streams.stdin,
      definition.action,
      config.maxRequestBytes,
    );
    const result = await dispatchCommand(command, request, {
      config,
      signingKey,
      launcher: adapters.launcher,
      supervisor: adapters.supervisor,
    });
    writeJson(streams.stdout, result.output);
    return result.exitCode;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    streams.stderr.write(`[broker:${command}] ${message}\n`);
    return 1;
  }
}

async function main(): Promise<void> {
  const exitCode = await runBrokerCli(process.argv.slice(2), {
    stdin: process.stdin,
    stdout: process.stdout,
    stderr: process.stderr,
    env: process.env,
  });
  process.exitCode = exitCode;
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  void main();
}
