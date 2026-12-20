import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

import { createPpidRepository, PpidIdempotencyConflictError } from "./repository.js";

function parseJson(text: string): unknown {
  return z.unknown().parse(JSON.parse(text));
}

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}

async function captureError(operation: Promise<unknown>): Promise<unknown> {
  try {
    await operation;
  } catch (error) {
    return error;
  }
  return undefined;
}

function errorCode(error: unknown): string {
  if (error instanceof Error && "code" in error && typeof error["code"] === "string") {
    return error["code"];
  }
  return "";
}

const draft = {
  applicantName: "  Rina  Pratama ",
  email: "RINA@EXAMPLE.TEST ",
  informationRequested: "  Village budget data ",
  purpose: "  Public oversight ",
};

const directories: string[] = [];

async function createRepository() {
  const directory = await mkdtemp(path.join(tmpdir(), "ppid-repository-"));
  directories.push(directory);
  return {
    dataFile: path.join(directory, "applications.json"),
    repository: createPpidRepository(path.join(directory, "applications.json")),
  };
}

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe("PPID repository", () => {
  it("returns the same reference for a matching idempotency key and normalized draft", async () => {
    const { repository } = await createRepository();

    const first = await repository.create(draft, "f6b5ef4b-447c-45f0-90cf-99f87b2a83bc");
    const duplicate = await repository.create(
      {
        ...draft,
        applicantName: "Rina Pratama",
        email: "rina@example.test",
        informationRequested: "Village budget data",
        purpose: "Public oversight",
      },
      "f6b5ef4b-447c-45f0-90cf-99f87b2a83bc",
    );

    expect(first.reference).toMatch(/^PPID-TEST-[A-F0-9]{12}$/);
    expect(duplicate.reference).toBe(first.reference);
  });

  it("rejects a reused idempotency key with different normalized input", async () => {
    const { repository } = await createRepository();
    const key = "7f33b599-8dee-420f-8b10-e4bf69c58c0e";

    await repository.create(draft, key);

    await expect(
      repository.create({ ...draft, purpose: "Different purpose" }, key),
    ).rejects.toBeInstanceOf(PpidIdempotencyConflictError);
  });

  it("returns explicit not_found for an unknown reference", async () => {
    const { repository } = await createRepository();

    await expect(repository.get("PPID-TEST-000000000000")).resolves.toEqual({
      status: "not_found",
    });
  });

  it("persists complete JSON through a temporary file and atomic rename", async () => {
    const { dataFile, repository } = await createRepository();

    await repository.create(draft, "28d5b406-f1a9-4f96-b9d7-026b3fa2e90e");

    const persisted = z
      .object({ applications: z.array(z.object({ reference: z.string() })) })
      .parse(parseJson(await readFile(dataFile, "utf8")));
    expect(persisted.applications).toHaveLength(1);
    expect(requiredValue(persisted.applications[0]).reference).toMatch(/^PPID-TEST-/);
    await expect(readFile(`${dataFile}.tmp`, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("does not retain a failed write in memory before a later retry persists it", async () => {
    const { dataFile, repository } = await createRepository();
    const key = "928ea9ed-4420-4f8e-9beb-2fad10e50517";
    await repository.get("PPID-TEST-000000000000");
    await mkdir(dataFile);

    const firstFailure = await captureError(repository.createWithResult(draft, key));
    expect(errorCode(firstFailure)).toMatch(/^(EISDIR|EPERM)$/);
    const failedData = z
      .object({ applications: z.array(z.object({ reference: z.string() })) })
      .parse(parseJson(await readFile(`${dataFile}.tmp`, "utf8")));
    const failedApplication = requiredValue(failedData.applications[0]);

    await expect(repository.get(failedApplication.reference)).resolves.toEqual({
      status: "not_found",
    });
    const secondFailure = await captureError(repository.createWithResult(draft, key));
    expect(errorCode(secondFailure)).toMatch(/^(EISDIR|EPERM)$/);

    await rm(dataFile, { recursive: true });
    const retry = await repository.createWithResult(draft, key);

    expect(retry.duplicate).toBe(false);
    await expect(repository.get(retry.application.reference)).resolves.toMatchObject({
      reference: retry.application.reference,
    });
    const persistedRetry = z
      .object({ applications: z.array(z.object({ reference: z.string() })) })
      .parse(parseJson(await readFile(dataFile, "utf8")));
    expect(persistedRetry.applications).toHaveLength(1);
    expect(requiredValue(persistedRetry.applications[0]).reference).toBe(
      retry.application.reference,
    );
  });
});
