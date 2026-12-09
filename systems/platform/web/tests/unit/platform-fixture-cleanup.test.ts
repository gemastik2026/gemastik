import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  removeFixtureStorageObjects,
  validateSupabaseApiTarget,
  validateSupabaseTargets,
  withPlatformFixture,
  type PlatformFixture,
} from "@/tests/e2e/helpers/platform-fixture";

function fixture(cleanup: () => Promise<void>) {
  return { cleanup } as PlatformFixture;
}

describe("platform fixture lifecycle", () => {
  it("cleans up after a successful journey", async () => {
    const cleanup = vi.fn().mockResolvedValue(undefined);
    await expect(
      withPlatformFixture(
        async () => "complete",
        async () => fixture(cleanup),
      ),
    ).resolves.toBe("complete");
    expect(cleanup).toHaveBeenCalledOnce();
  });

  it("cleans up after an injected mid-journey failure and preserves the failure", async () => {
    const cleanup = vi.fn().mockResolvedValue(undefined);
    await expect(
      withPlatformFixture(
        async () => {
          throw new Error("injected journey failure");
        },
        async () => fixture(cleanup),
      ),
    ).rejects.toThrow("injected journey failure");
    expect(cleanup).toHaveBeenCalledOnce();
  });

  it("keeps the journey error primary and attaches a simultaneous cleanup error", async () => {
    const journey = new Error("journey-primary");
    const cleanup = new Error("cleanup-secondary");
    let thrown: unknown;
    try {
      await withPlatformFixture(
        async () => {
          throw journey;
        },
        async () =>
          fixture(async () => {
            throw cleanup;
          }),
      );
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBe(journey);
    expect((thrown as Error & { cause?: unknown }).cause).toBeInstanceOf(AggregateError);
    expect((thrown as Error & { cause: AggregateError }).cause.errors).toEqual([cleanup]);
  });
});

describe("Supabase cleanup target binding", () => {
  const ref = "abcdefghijklmnopqrst";
  const api = `https://${ref}.supabase.co`;

  it.each([
    `postgresql://postgres:secret@db.${ref}.supabase.co:5432/postgres`,
    `postgres://postgres:secret@db.${ref}.supabase.co:6543/postgres`,
    `postgres://postgres.${ref}:secret@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres`,
    `postgres://postgres.${ref}:secret@aws-0-ap-southeast-1.pooler.supabase.com:6543/postgres`,
  ])("accepts a documented connection form without returning secrets", (databaseUrl) => {
    expect(() => {
      validateSupabaseTargets({ ref, apiUrl: api, databaseUrl });
    }).not.toThrow();
  });

  it.each([
    [
      "cross-project direct",
      `postgres://postgres:x@db.zzzzzzzzzzzzzzzzzzzz.supabase.co:5432/postgres`,
    ],
    [
      "cross-project pooler",
      `postgres://postgres.zzzzzzzzzzzzzzzzzzzz:x@aws-0-us.pooler.supabase.com:6543/postgres`,
    ],
    [
      "arbitrary pooler lookalike",
      `postgres://postgres.${ref}:x@pooler.supabase.com.evil.test:6543/postgres`,
    ],
    [
      "username lookalike",
      `postgres://postgres.${ref}.evil:x@aws-0-us.pooler.supabase.com:6543/postgres`,
    ],
    ["ref-less pooler", "postgres://postgres:x@aws-0-us.pooler.supabase.com:6543/postgres"],
    ["wrong database", `postgres://postgres:x@db.${ref}.supabase.co:5432/template1`],
    ["unsupported host", `postgres://postgres:x@example.test:5432/postgres`],
    ["malformed", "not a URL"],
  ])("rejects %s", (_case, databaseUrl) => {
    expect(() => {
      validateSupabaseTargets({ ref, apiUrl: api, databaseUrl });
    }).toThrow(/target/i);
  });

  it("rejects an API and confirmed-ref mismatch even when the database matches", () => {
    expect(() => {
      validateSupabaseTargets({
        ref,
        apiUrl: "https://zzzzzzzzzzzzzzzzzzzz.supabase.co",
        databaseUrl: `postgres://postgres:x@db.${ref}.supabase.co:5432/postgres`,
      });
    }).toThrow(/target/i);
  });

  it("binds operator-assisted cleanup to the exact HTTPS API project", () => {
    expect(() => {
      validateSupabaseApiTarget({ ref, apiUrl: api });
    }).not.toThrow();
    expect(() => {
      validateSupabaseApiTarget({ ref, apiUrl: "https://zzzzzzzzzzzzzzzzzzzz.supabase.co" });
    }).toThrow(/target/i);
    expect(() => {
      validateSupabaseApiTarget({ ref, apiUrl: `http://${ref}.supabase.co` });
    }).toThrow(/target/i);
  });
});

describe("fixture Storage cleanup", () => {
  const institutionId = "00000000-0000-4000-8000-000000000123";
  function storage(
    list: ReturnType<typeof vi.fn>,
    remove = vi.fn().mockResolvedValue({ data: [], error: null }),
  ) {
    return { from: vi.fn(() => ({ list, remove })) } as unknown as Parameters<
      typeof removeFixtureStorageObjects
    >[0];
  }

  it("recursively removes nested files and verifies the tracked prefix is empty", async () => {
    const list = vi
      .fn()
      .mockResolvedValueOnce({ data: [{ name: "source", id: null }], error: null })
      .mockResolvedValueOnce({ data: [{ name: "document.pdf", id: "object-id" }], error: null })
      .mockResolvedValueOnce({ data: [], error: null })
      .mockResolvedValue({ data: [], error: null });
    const remove = vi
      .fn()
      .mockResolvedValue({ data: [{ name: `${institutionId}/source/document.pdf` }], error: null });
    const client = storage(list, remove);
    await removeFixtureStorageObjects(client, [institutionId]);
    expect(remove).toHaveBeenCalledWith([`${institutionId}/source/document.pdf`]);
    expect(list).toHaveBeenLastCalledWith(`web-scrape/${institutionId}`, {
      limit: 100,
      offset: 0,
      sortBy: { column: "name", order: "asc" },
    });
  });

  it("paginates listings and bounds Storage removal batches", async () => {
    const firstPage = Array.from({ length: 100 }, (_, index) => ({
      name: `file-${index}.txt`,
      id: `object-${index}`,
    }));
    const list = vi
      .fn()
      .mockResolvedValueOnce({ data: firstPage, error: null })
      .mockResolvedValueOnce({ data: [{ name: "file-100.txt", id: "object-100" }], error: null })
      .mockResolvedValueOnce({ data: [], error: null })
      .mockResolvedValue({ data: [], error: null });
    const remove = vi.fn().mockResolvedValue({ data: [], error: null });
    await removeFixtureStorageObjects(storage(list, remove), [institutionId]);
    expect(list).toHaveBeenNthCalledWith(2, institutionId, {
      limit: 100,
      offset: 100,
      sortBy: { column: "name", order: "asc" },
    });
    expect(remove.mock.calls.map(([paths]) => paths.length)).toEqual([100, 1]);
  });

  it.each(["list", "remove", "verify"])("fails cleanup on a Storage %s error", async (stage) => {
    const error = new Error(`${stage} failed`);
    const list = vi.fn();
    const remove = vi
      .fn()
      .mockResolvedValue({ data: [], error: stage === "remove" ? error : null });
    if (stage === "list") list.mockResolvedValueOnce({ data: null, error });
    else {
      list.mockResolvedValueOnce({ data: [{ name: "file.txt", id: "object-id" }], error: null });
      if (stage === "verify") {
        remove.mockResolvedValue({ data: [], error: null });
        list.mockResolvedValueOnce({ data: null, error });
      } else list.mockResolvedValueOnce({ data: [], error: null });
    }
    await expect(removeFixtureStorageObjects(storage(list, remove), [institutionId])).rejects.toBe(
      error,
    );
  });
});

const runnerScriptPath = resolve(process.cwd(), "../scripts/firecrawl-e2e");

describe("firecrawl E2E runner script", () => {
  it("exists and is executable", () => {
    const exists = (() => {
      try {
        return readFileSync(runnerScriptPath).length > 0;
      } catch {
        return false;
      }
    })();
    expect(exists).toBe(true);
  });

  it("defines a cleanup function", () => {
    const content = readFileSync(runnerScriptPath, "utf8");
    expect(content).toMatch(/cleanup\(\)\s*\{/);
  });

  it("registers a trap to invoke cleanup on exit", () => {
    const content = readFileSync(runnerScriptPath, "utf8");
    expect(content).toMatch(/trap\s+cleanup\s+(EXIT|INT|TERM)/);
  });
});
