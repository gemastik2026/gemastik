import "server-only";

import { randomUUID } from "node:crypto";
import { z } from "zod";
import { normalizedSkillPathSchema } from "@/lib/skills/schema";
import type { SkillWorkingFile } from "@/lib/skills/types";
import type { CreatorSandboxResult } from "./contracts";
import type { CreatorSandboxInput } from "./tools";

export type CreatorSandboxClient = {
  run(input: CreatorSandboxInput): Promise<CreatorSandboxResult>;
};

export const CREATOR_SANDBOX_PACKAGE_BYTES = 20 * 1024 * 1024;
export const CREATOR_SANDBOX_MAX_FILES = 5_000;
export const CREATOR_SANDBOX_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

const sandboxResponseSchema = z.object({
  request_id: z.uuid(),
  status: z.enum(["passed", "failed", "unavailable"]),
  exit_code: z.number().int().nullable(),
  stdout: z.string(),
  stderr: z.string(),
  error_code: z.string().nullable(),
}).strict();

export class SandboxClientError extends Error {
  constructor(readonly code: string, message?: string) {
    super(message ?? code);
    this.name = "SandboxClientError";
  }
}

function encodeFile(path: string, text: string) {
  return {
    path,
    content_base64: Buffer.from(text, "utf-8").toString("base64"),
    kind: "file" as const,
  };
}

function validateArgv(argv: string[]): string[] {
  if (argv.length < 2) throw new SandboxClientError("CREATOR_SANDBOX_ARGV_DENIED");
  if (argv.length > 64) throw new SandboxClientError("CREATOR_SANDBOX_ARGV_DENIED");
  let total = 0;
  for (const item of argv) {
    if (item.startsWith("/") || item.split(/[\\/]/).includes("..")) {
      throw new SandboxClientError("CREATOR_SANDBOX_ARGV_DENIED");
    }
    const byteLength = Buffer.byteLength(item, "utf-8");
    if (byteLength > 4096) throw new SandboxClientError("CREATOR_SANDBOX_ARGV_DENIED");
    total += byteLength;
  }
  if (total > 32768) throw new SandboxClientError("CREATOR_SANDBOX_ARGV_DENIED");
  return argv;
}

function validatePath(path: string): void {
  try {
    normalizedSkillPathSchema.parse(path);
  } catch {
    throw new SandboxClientError("CREATOR_SANDBOX_PATH_DENIED");
  }
}

function preparePackageFiles(files: SkillWorkingFile[]) {
  const seen = new Set<string>();
  let totalBytes = 0;
  const packageFiles: Array<{ path: string; content_base64: string; kind: "file" }> = [];
  for (const file of files) {
    validatePath(file.path);
    if (file.origin.kind === "import") {
      throw new SandboxClientError(
        "CREATOR_SANDBOX_SYMLINK_DENIED",
        `Origin file ${file.path} tidak dapat diverifikasi sebagai file reguler.`,
      );
    }
    if (!file.isText || file.text === null) {
      throw new SandboxClientError(
        "CREATOR_SANDBOX_BINARY_DENIED",
        `File biner ${file.path} tidak dikirim ke sandbox.`,
      );
    }
    if (seen.has(file.path)) throw new SandboxClientError("CREATOR_SANDBOX_PATH_DENIED");
    seen.add(file.path);
    totalBytes += Buffer.byteLength(file.text, "utf-8");
    if (totalBytes > CREATOR_SANDBOX_PACKAGE_BYTES) {
      throw new SandboxClientError("CREATOR_SANDBOX_TOO_LARGE");
    }
    packageFiles.push(encodeFile(file.path, file.text));
  }
  return { packageFiles, totalBytes };
}

function statusCodeError(status: number): string {
  if (status === 401 || status === 403) return "CREATOR_SANDBOX_UNAUTHORIZED";
  if (status === 422) return "CREATOR_SANDBOX_REQUEST_REJECTED";
  if (status === 413) return "CREATOR_SANDBOX_REQUEST_TOO_LARGE";
  return "CREATOR_SANDBOX_UNAVAILABLE";
}

async function readResponseText(response: Response): Promise<string> {
  const declared = response.headers.get("content-length");
  if (declared !== null && Number(declared) > CREATOR_SANDBOX_MAX_RESPONSE_BYTES) {
    throw new SandboxClientError("CREATOR_SANDBOX_RESPONSE_TOO_LARGE");
  }
  const reader = response.body?.getReader();
  if (reader === undefined) {
    const text = await response.text();
    if (new TextEncoder().encode(text).byteLength > CREATOR_SANDBOX_MAX_RESPONSE_BYTES) {
      throw new SandboxClientError("CREATOR_SANDBOX_RESPONSE_TOO_LARGE");
    }
    return text;
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > CREATOR_SANDBOX_MAX_RESPONSE_BYTES) {
        await reader.cancel();
        throw new SandboxClientError("CREATOR_SANDBOX_RESPONSE_TOO_LARGE");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString("utf8");
}

export function createCreatorSandboxClient(config: {
  url: string;
  token: string;
  fetchImpl?: typeof fetch;
}): CreatorSandboxClient {
  const fetcher = config.fetchImpl ?? fetch;
  const endpoint = `${config.url.replace(/\/+$/, "")}/v1/checks`;

  return {
    async run(input) {
      const argv = validateArgv(input.argv);
      const { packageFiles, totalBytes: packageBytes } = preparePackageFiles(input.workingFiles);
      let totalBytes = packageBytes;
      const inputFiles = input.inputFiles.map((file) => {
        validatePath(file.path);
        totalBytes += Buffer.byteLength(file.text, "utf-8");
        return encodeFile(file.path, file.text);
      });
      if (packageFiles.length + inputFiles.length > CREATOR_SANDBOX_MAX_FILES) {
        throw new SandboxClientError("CREATOR_SANDBOX_TOO_LARGE");
      }
      if (totalBytes > CREATOR_SANDBOX_PACKAGE_BYTES) {
        throw new SandboxClientError("CREATOR_SANDBOX_TOO_LARGE");
      }

      const body = JSON.stringify({
        request_id: randomUUID(),
        argv,
        package_files: packageFiles,
        input_files: inputFiles,
      });

      let response: Response;
      try {
        response = await fetcher(endpoint, {
          method: "POST",
          headers: {
            authorization: `Bearer ${config.token}`,
            "content-type": "application/json",
            accept: "application/json",
          },
          body,
          signal: input.signal,
        });
      } catch (error) {
        if ((error as { name?: string } | null)?.name === "AbortError") throw error;
        throw new SandboxClientError("CREATOR_SANDBOX_UNAVAILABLE");
      }

      const text = await readResponseText(response);
      if (!response.ok) {
        throw new SandboxClientError(statusCodeError(response.status));
      }

      const contentType = response.headers.get("content-type") ?? "";
      if (!contentType.toLowerCase().includes("application/json")) {
        throw new SandboxClientError("CREATOR_SANDBOX_RESPONSE_INVALID");
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new SandboxClientError("CREATOR_SANDBOX_RESPONSE_INVALID");
      }
      const wire = sandboxResponseSchema.safeParse(parsed);
      if (!wire.success) throw new SandboxClientError("CREATOR_SANDBOX_RESPONSE_INVALID");

      if (wire.data.status === "unavailable") {
        throw new SandboxClientError(
          "CREATOR_SANDBOX_UNAVAILABLE",
          wire.data.error_code ?? "CREATOR_SANDBOX_UNAVAILABLE",
        );
      }

      return {
        requestId: wire.data.request_id,
        status: wire.data.status,
        exitCode: wire.data.exit_code,
        stdout: wire.data.stdout,
        stderr: wire.data.stderr,
        errorCode: wire.data.error_code,
      };
    },
  };
}
