import { describe, expect, it, vi } from "vitest";
import type { SkillWorkingFile } from "@/lib/skills/types";
import type { CreatorSandboxInput } from "@/lib/skill-creator/tools";
import {
  SandboxClientError,
  createCreatorSandboxClient,
} from "@/lib/skill-creator/sandbox-client";

const TOKEN = "creator-sandbox-token-at-least-32-characters";
const REQUEST_ID = "33333333-3333-4333-8333-333333333333";

function workingFile(overrides: Partial<SkillWorkingFile> = {}): SkillWorkingFile {
  return {
    id: "00000000-0000-4000-8000-000000000001",
    path: "SKILL.md",
    mimeType: "text/markdown",
    byteSize: 8,
    checksum: "a".repeat(64),
    isText: true,
    text: "# Hello",
    stagedFileToken: null,
    origin: { kind: "inline" },
    ...overrides,
  };
}

function input(overrides: Partial<CreatorSandboxInput> = {}): CreatorSandboxInput {
  return {
    workingFiles: [
      workingFile(),
      workingFile({ path: "scripts/check.py", text: "print('x')" }),
    ],
    argv: ["python3", "scripts/check.py"],
    inputFiles: [{ path: "inputs/in.txt", text: "hello" }],
    signal: new AbortController().signal,
    ...overrides,
  };
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function passedResponse(): Response {
  return jsonResponse({
    request_id: REQUEST_ID,
    status: "passed",
    exit_code: 0,
    stdout: "ok",
    stderr: "",
    error_code: null,
  });
}

describe("createCreatorSandboxClient", () => {
  it("posts only wire fields with the bearer token to the private endpoint", async () => {
    const fetch = vi.fn().mockResolvedValue(passedResponse());
    const client = createCreatorSandboxClient({
      url: "http://ai-plane-tunnel:9631",
      token: TOKEN,
      fetchImpl: fetch,
    });
    const result = await client.run(input());

    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe("http://ai-plane-tunnel:9631/v1/checks");
    expect(init.method).toBe("POST");
    expect(init.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(init.headers["content-type"]).toBe("application/json");

    const body = JSON.parse(init.body);
    expect(Object.keys(body).sort()).toEqual([
      "argv", "input_files", "package_files", "request_id",
    ]);
    for (const forbidden of ["env", "network", "mounts", "credentials", "database", "storage", "token", "url"]) {
      expect(Object.keys(body)).not.toContain(forbidden);
    }
    expect(body.argv).toEqual(["python3", "scripts/check.py"]);
    expect(body.package_files.map((f: { path: string }) => f.path).sort()).toEqual([
      "SKILL.md", "scripts/check.py",
    ]);
    expect(body.input_files).toEqual([{
      path: "inputs/in.txt",
      content_base64: Buffer.from("hello").toString("base64"),
      kind: "file",
    }]);
    expect(body.request_id).toBeTypeOf("string");

    expect(result).toEqual({
      requestId: REQUEST_ID,
      status: "passed",
      exitCode: 0,
      stdout: "ok",
      stderr: "",
      errorCode: null,
    });
    expect(JSON.stringify(result)).not.toContain(TOKEN);
    expect(JSON.stringify(result)).not.toContain("ai-plane-tunnel");
  });

  it("maps a failed status into the camel-case result", async () => {
    const fetch = vi.fn().mockResolvedValue(jsonResponse({
      request_id: REQUEST_ID,
      status: "failed",
      exit_code: 2,
      stdout: "",
      stderr: "boom",
      error_code: null,
    }));
    const client = createCreatorSandboxClient({ url: "http://localhost:9631", token: TOKEN, fetchImpl: fetch });
    const result = await client.run(input());
    expect(result.status).toBe("failed");
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toBe("boom");
  });

  it("throws a recoverable error when the sandbox is unavailable", async () => {
    const fetch = vi.fn().mockResolvedValue(jsonResponse({
      request_id: REQUEST_ID,
      status: "unavailable",
      exit_code: null,
      stdout: "",
      stderr: "",
      error_code: "SANDBOX_UNAVAILABLE",
    }));
    const client = createCreatorSandboxClient({ url: "http://localhost:9631", token: TOKEN, fetchImpl: fetch });
    await expect(client.run(input())).rejects.toMatchObject({
      code: "CREATOR_SANDBOX_UNAVAILABLE",
    });
  });

  it("treats HTTP 5xx as unavailable without exposing the token", async () => {
    const fetch = vi.fn().mockResolvedValue(new Response("boom", { status: 500 }));
    const client = createCreatorSandboxClient({ url: "http://localhost:9631", token: TOKEN, fetchImpl: fetch });
    try {
      await client.run(input());
      throw new Error("expected rejection");
    } catch (error) {
      expect(error).toBeInstanceOf(SandboxClientError);
      expect((error as SandboxClientError).code).toBe("CREATOR_SANDBOX_UNAVAILABLE");
      expect((error as Error).message).not.toContain(TOKEN);
    }
  });

  it("rejects malformed responses", async () => {
    const fetch = vi.fn().mockResolvedValue(jsonResponse({ request_id: 123 }));
    const client = createCreatorSandboxClient({ url: "http://localhost:9631", token: TOKEN, fetchImpl: fetch });
    await expect(client.run(input())).rejects.toMatchObject({
      code: "CREATOR_SANDBOX_RESPONSE_INVALID",
    });
  });

  it("rejects responses larger than 2 MiB", async () => {
    const oversized = {
      request_id: REQUEST_ID,
      status: "failed",
      exit_code: 1,
      stdout: "x".repeat(2 * 1024 * 1024 + 128),
      stderr: "",
      error_code: null,
    };
    const fetch = vi.fn().mockResolvedValue(jsonResponse(oversized));
    const client = createCreatorSandboxClient({ url: "http://localhost:9631", token: TOKEN, fetchImpl: fetch });
    await expect(client.run(input())).rejects.toMatchObject({
      code: "CREATOR_SANDBOX_RESPONSE_TOO_LARGE",
    });
  });

  it("aborts the response read once the 2 MiB cap is exceeded mid-stream", async () => {
    let cancelled = false;
    let pulled = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        if (pulled <= 10) {
          controller.enqueue(new TextEncoder().encode("x".repeat(512 * 1024)));
        } else {
          controller.close();
        }
      },
      cancel() {
        cancelled = true;
      },
    });
    const fetch = vi.fn().mockResolvedValue(new Response(stream, {
      status: 200,
      headers: { "content-type": "application/json" },
    }));
    const client = createCreatorSandboxClient({ url: "http://localhost:9631", token: TOKEN, fetchImpl: fetch });
    await expect(client.run(input())).rejects.toMatchObject({
      code: "CREATOR_SANDBOX_RESPONSE_TOO_LARGE",
    });
    expect(cancelled).toBe(true);
    expect(pulled).toBeLessThan(10);
  });

  it("propagates abort to the fetch request", async () => {
    const controller = new AbortController();
    const fetch = vi.fn().mockImplementation((_url, init) => new Promise((_resolve, reject) => {
      init.signal.addEventListener("abort", () => {
        reject(new DOMException("aborted", "AbortError"));
      });
    }));
    const client = createCreatorSandboxClient({ url: "http://localhost:9631", token: TOKEN, fetchImpl: fetch });
    const promise = client.run(input({ signal: controller.signal }));
    controller.abort();
    await expect(promise).rejects.toMatchObject({ name: "AbortError" });
    expect(fetch.mock.calls[0][1].signal).toBe(controller.signal);
  });

  it("rejects binary working files before any fetch", async () => {
    const fetch = vi.fn();
    const client = createCreatorSandboxClient({ url: "http://localhost:9631", token: TOKEN, fetchImpl: fetch });
    await expect(client.run(input({
      workingFiles: [workingFile({ isText: false, text: null })],
    }))).rejects.toMatchObject({ code: "CREATOR_SANDBOX_BINARY_DENIED" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("rejects symlink-like import origins before any fetch", async () => {
    const fetch = vi.fn();
    const client = createCreatorSandboxClient({ url: "http://localhost:9631", token: TOKEN, fetchImpl: fetch });
    await expect(client.run(input({
      workingFiles: [workingFile({
        origin: { kind: "import", importId: "00000000-0000-4000-8000-000000000009", sourcePath: "x", checksum: "b".repeat(64) },
      })],
    }))).rejects.toMatchObject({ code: "CREATOR_SANDBOX_SYMLINK_DENIED" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("rejects traversal and absolute package paths before any fetch", async () => {
    const fetch = vi.fn();
    const client = createCreatorSandboxClient({ url: "http://localhost:9631", token: TOKEN, fetchImpl: fetch });
    await expect(client.run(input({
      workingFiles: [workingFile({ path: "../escape.py" })],
    }))).rejects.toMatchObject({ code: "CREATOR_SANDBOX_PATH_DENIED" });
    await expect(client.run(input({
      workingFiles: [workingFile({ path: "/etc/passwd" })],
    }))).rejects.toMatchObject({ code: "CREATOR_SANDBOX_PATH_DENIED" });
    await expect(client.run(input({ argv: ["python3", "/scripts/check.py"] })))
      .rejects.toMatchObject({ code: "CREATOR_SANDBOX_ARGV_DENIED" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("rejects oversized package payloads before any fetch", async () => {
    const fetch = vi.fn();
    const client = createCreatorSandboxClient({ url: "http://localhost:9631", token: TOKEN, fetchImpl: fetch });
    const blob = "y".repeat(20 * 1024 * 1024 + 128);
    await expect(client.run(input({
      workingFiles: [workingFile({ path: "big.txt", text: blob })],
    }))).rejects.toMatchObject({ code: "CREATOR_SANDBOX_TOO_LARGE" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("rejects package plus input bytes over 20 MiB before any fetch", async () => {
    const fetch = vi.fn();
    const client = createCreatorSandboxClient({ url: "http://localhost:9631", token: TOKEN, fetchImpl: fetch });
    await expect(client.run(input({
      workingFiles: [workingFile({ path: "big.txt", text: "y".repeat(19 * 1024 * 1024) })],
      inputFiles: [{ path: "inputs/in.txt", text: "z".repeat(2 * 1024 * 1024) }],
    }))).rejects.toMatchObject({ code: "CREATOR_SANDBOX_TOO_LARGE" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("rejects backslash traversal in argv before any fetch", async () => {
    const fetch = vi.fn();
    const client = createCreatorSandboxClient({ url: "http://localhost:9631", token: TOKEN, fetchImpl: fetch });
    await expect(client.run(input({ argv: ["python3", "scripts\\..\\escape.py"] })))
      .rejects.toMatchObject({ code: "CREATOR_SANDBOX_ARGV_DENIED" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("counts package and input files against the 5000-file cap before any fetch", async () => {
    const fetch = vi.fn();
    const client = createCreatorSandboxClient({ url: "http://localhost:9631", token: TOKEN, fetchImpl: fetch });
    const files = Array.from({ length: 4999 }, (_, i) => workingFile({ path: `f${i}.md`, text: "x" }));
    const inputFiles = [
      { path: "inputs/a.txt", text: "a" },
      { path: "inputs/b.txt", text: "b" },
    ];
    await expect(client.run(input({ workingFiles: files, inputFiles })))
      .rejects.toMatchObject({ code: "CREATOR_SANDBOX_TOO_LARGE" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("maps fetch network failures to unavailable", async () => {
    const fetch = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));
    const client = createCreatorSandboxClient({ url: "http://localhost:9631", token: TOKEN, fetchImpl: fetch });
    await expect(client.run(input())).rejects.toMatchObject({
      code: "CREATOR_SANDBOX_UNAVAILABLE",
    });
  });
});
