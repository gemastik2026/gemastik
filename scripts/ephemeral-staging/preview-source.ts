import { execFile } from "node:child_process";
import { mkdirSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const MAX_SOURCE_ARCHIVE_BYTES = 512 * 1024 * 1024;
const SHA_PATTERN = /^[0-9a-f]{40}$/;

export interface PreviewSourceRequest {
  repository: string;
  prNumber: number;
  candidateSha: string;
  workspaceDir: string;
}

export interface PreviewSourceResult {
  archivePath: string;
  cleanup(): Promise<void>;
}

export type PreviewSourceProvider = (request: PreviewSourceRequest) => Promise<PreviewSourceResult>;

export interface GitPreviewSourceOptions {
  gitBinary?: string | undefined;
  remoteUrl?: ((repository: string) => string) | undefined;
  timeoutMs?: number | undefined;
}

function fail(message: string): never {
  throw new Error(message);
}

export function createGitPreviewSourceProvider(
  options: GitPreviewSourceOptions = {},
): PreviewSourceProvider {
  const gitBinary = options.gitBinary ?? "git";
  const remoteUrl =
    options.remoteUrl ?? ((repository: string) => `https://github.com/${repository}.git`);
  const timeoutMs = options.timeoutMs ?? 5 * 60 * 1000;
  return async (request) => {
    if (
      !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(request.repository) ||
      !Number.isSafeInteger(request.prNumber) ||
      request.prNumber <= 0 ||
      !SHA_PATTERN.test(request.candidateSha) ||
      !path.isAbsolute(request.workspaceDir)
    ) {
      fail("Permintaan source preview tidak valid");
    }
    const workDir = path.join(request.workspaceDir, "source-work");
    const archivePath = path.join(request.workspaceDir, "source.tar");
    rmSync(workDir, { recursive: true, force: true });
    mkdirSync(workDir, { recursive: true, mode: 0o700 });
    const env = {
      ...process.env,
      GIT_TERMINAL_PROMPT: "0",
      GIT_CONFIG_NOSYSTEM: "1",
    };
    const runGit = async (args: readonly string[]): Promise<string> => {
      const result = await execFileAsync(gitBinary, [...args], {
        cwd: workDir,
        env,
        windowsHide: true,
        timeout: timeoutMs,
        maxBuffer: 1024 * 1024,
      });
      return result.stdout.trim();
    };
    try {
      await runGit(["init", "--quiet"]);
      await runGit(["remote", "add", "origin", remoteUrl(request.repository)]);
      await runGit([
        "fetch",
        "--quiet",
        "--depth=1",
        "--no-tags",
        "origin",
        `refs/pull/${String(request.prNumber)}/head`,
      ]);
      const fetchedSha = await runGit(["rev-parse", "FETCH_HEAD^{commit}"]);
      if (fetchedSha !== request.candidateSha) {
        fail(`SHA source tidak cocok: ${fetchedSha} != ${request.candidateSha}`);
      }
      await runGit(["archive", "--format=tar", `--output=${archivePath}`, request.candidateSha]);
      const size = statSync(archivePath).size;
      if (size <= 0 || size > MAX_SOURCE_ARCHIVE_BYTES) {
        fail(`Ukuran arsip source di luar batas: ${String(size)}`);
      }
      return {
        archivePath,
        cleanup() {
          rmSync(workDir, { recursive: true, force: true });
          return Promise.resolve();
        },
      };
    } catch (error) {
      rmSync(workDir, { recursive: true, force: true });
      rmSync(archivePath, { force: true });
      throw error instanceof Error ? error : new Error(String(error));
    }
  };
}

export const defaultPreviewSourceProvider: PreviewSourceProvider = createGitPreviewSourceProvider();
