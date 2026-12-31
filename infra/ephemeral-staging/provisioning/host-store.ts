import { spawn } from "node:child_process";
import process from "node:process";

export type HostCredentialKind = "verifier" | "preview";

export interface HostVerifierInstallInput {
  readonly appId: number;
  readonly installationId: number;
  readonly repositoryId: number;
  readonly repository: string;
  readonly privateKey: Buffer;
  readonly credentialKind?: HostCredentialKind | undefined;
}

export interface HostVerifierInstallResult {
  readonly keyPath: string;
  readonly metadataPath: string;
}

export type StoreHostVerifier = (
  input: HostVerifierInstallInput,
) => Promise<HostVerifierInstallResult>;

export interface SshHostVerifierOptions {
  readonly host?: string | undefined;
  readonly user?: string | undefined;
  readonly sshCommand?: string | undefined;
  readonly timeoutMs?: number | undefined;
  readonly remoteHome?: string | undefined;
}

const TARGET_PATTERN = /^[A-Za-z0-9_.:-]+$/;
const USER_PATTERN = /^[A-Za-z0-9_.-]+$/;
const ABSOLUTE_HOME_PATTERN = /^\/[A-Za-z0-9._/-]+$/;

function credentialPaths(
  remoteHome: string,
): Readonly<
  Record<HostCredentialKind, { keyPath: string; metadataPath: string; remoteCommand: string }>
> {
  const root = remoteHome.replace(/\/+$/, "");
  return {
    verifier: {
      keyPath: `${root}/.gemastik/secrets/nightly/verifier-app.pem`,
      metadataPath: `${root}/.gemastik/secrets/nightly/verifier-app.json`,
      remoteCommand: `"${root}/.gemastik/bin/install-verifier-app"`,
    },
    preview: {
      keyPath: `${root}/.gemastik/secrets/preview/preview-app.pem`,
      metadataPath: `${root}/.gemastik/secrets/preview/preview-app.json`,
      remoteCommand: `"${root}/.gemastik/bin/install-preview-app"`,
    },
  };
}

function safeErrorOutput(text: string, privateKey: string): string {
  return text
    .split(privateKey.trim())
    .join("[REDACTED_PRIVATE_KEY]")
    .replace(
      /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
      "[REDACTED_PRIVATE_KEY]",
    )
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 300);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function createSshHostVerifierStore(
  options: SshHostVerifierOptions = {},
): StoreHostVerifier {
  const host = options.host ?? process.env["GEMASTIK_SUPERVISOR_HOST"] ?? "ai-server";
  const user = options.user ?? process.env["GEMASTIK_SUPERVISOR_USER"];
  const sshCommand = options.sshCommand ?? "ssh";
  const timeoutMs = options.timeoutMs ?? 60_000;
  if (!TARGET_PATTERN.test(host)) throw new Error("Host supervisor SSH tidak valid");
  if (user !== undefined && !USER_PATTERN.test(user)) {
    throw new Error("Pengguna SSH supervisor tidak valid");
  }
  const remoteHome = options.remoteHome ?? (user === undefined ? "/home/faishal" : `/home/${user}`);
  if (!ABSOLUTE_HOME_PATTERN.test(remoteHome) || remoteHome.includes("..")) {
    throw new Error("Home pengguna supervisor tidak valid");
  }
  const pathsByKind = credentialPaths(remoteHome);
  return (input) =>
    new Promise<HostVerifierInstallResult>((resolve, reject) => {
      const credentialKind = input.credentialKind ?? "verifier";
      const paths = pathsByKind[credentialKind];
      const privateKeyText = input.privateKey.toString("utf8");
      if (!privateKeyText.includes("-----BEGIN ") || !privateKeyText.includes("PRIVATE KEY-----")) {
        reject(new Error("Kunci privat App host-only tidak valid"));
        return;
      }
      const payload = JSON.stringify({
        schemaVersion: 1,
        kind: credentialKind,
        appId: input.appId,
        installationId: input.installationId,
        repositoryId: input.repositoryId,
        repository: input.repository,
        privateKey: privateKeyText,
      });
      const args = [
        "-T",
        "-o",
        "BatchMode=yes",
        "-o",
        "StrictHostKeyChecking=yes",
        "-o",
        "ConnectTimeout=30",
        "-o",
        "IdentitiesOnly=yes",
        "-o",
        "ClearAllForwardings=yes",
        "-o",
        "ForwardAgent=no",
        "-o",
        "RequestTTY=no",
      ];
      if (user !== undefined) args.push("-l", user);
      args.push(host, paths.remoteCommand);
      let child: ReturnType<typeof spawn>;
      try {
        child = spawn(sshCommand, args, {
          shell: false,
          windowsHide: true,
          stdio: ["pipe", "pipe", "pipe"],
        });
      } catch {
        reject(new Error("Program ssh tidak dapat dijalankan"));
        return;
      }
      let stdout = "";
      let stderr = "";
      let settled = false;
      const finish = (error: Error | null): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error) {
          reject(error);
          return;
        }
        let parsed: unknown;
        try {
          parsed = JSON.parse(stdout.trim());
        } catch {
          reject(new Error("Respons pemasangan kredensial host tidak valid"));
          return;
        }
        if (
          !isRecord(parsed) ||
          parsed["ok"] !== true ||
          parsed["keyPath"] !== paths.keyPath ||
          parsed["metadataPath"] !== paths.metadataPath
        ) {
          reject(new Error("Respons pemasangan kredensial host tidak sesuai kontrak"));
          return;
        }
        resolve({ keyPath: paths.keyPath, metadataPath: paths.metadataPath });
      };
      const timer = setTimeout(() => {
        try {
          child.kill();
        } catch {
          void 0;
        }
        finish(new Error("Waktu pemasangan kredensial host habis"));
      }, timeoutMs);
      child.stdout?.on("data", (chunk: Buffer) => {
        if (stdout.length < 16 * 1024) stdout += chunk.toString("utf8");
      });
      child.stderr?.on("data", (chunk: Buffer) => {
        if (stderr.length < 16 * 1024) stderr += chunk.toString("utf8");
      });
      child.once("error", () => {
        finish(new Error("Program ssh tidak dapat dijalankan"));
      });
      child.once("close", (code) => {
        if (code !== 0) {
          const detail = safeErrorOutput(stderr || stdout, privateKeyText);
          finish(
            new Error(`Pemasangan kredensial verifier di host gagal${detail ? `: ${detail}` : ""}`),
          );
          return;
        }
        finish(null);
      });
      child.stdin?.once("error", () => {
        finish(new Error("Gagal mengirim kredensial verifier ke host"));
      });
      child.stdin?.end(payload);
    });
}
