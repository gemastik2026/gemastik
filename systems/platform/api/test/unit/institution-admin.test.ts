import { describe, expect, it, vi } from "vitest";
import { instantiate } from "../helpers/runtime";
import { AuthService } from "../../src/auth/auth.service";
import { AppError } from "../../src/common/errors";
import { WorkspacesService } from "../../src/workspaces/workspaces.service";

const INSTITUTION_ID = "60000000-0000-4000-8000-000000000001";
const USER_ID = "70000000-0000-4000-8000-000000000001";
const MEMBER_ID = "80000000-0000-4000-8000-000000000001";

type InstitutionFixture = {
  id: string;
  name: string;
  status: "active" | "inactive";
};

function createWorkspaceHarness(
  options: {
    institution?: InstitutionFixture | null | undefined;
    membershipError?: Error | undefined;
    accountError?: Error | undefined;
  } = {},
) {
  const institution =
    options.institution === undefined
      ? { id: INSTITUTION_ID, name: "Dinas Kominfo", status: "active" }
      : options.institution;
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const manager = {
    query: vi.fn((sql: string, params: unknown[]) =>
      Promise.resolve().then(() => {
        calls.push({ sql, params });
        if (sql.includes("from public.institutions")) {
          return institution ? [institution] : [];
        }
        if (sql.includes("insert into public.institution_members")) {
          if (options.membershipError) throw options.membershipError;
          return [
            {
              id: MEMBER_ID,
              user_id: USER_ID,
              role: "institution_admin",
              status: "active",
              created_at: "2026-12-10T00:00:00.000Z",
            },
          ];
        }
        return [];
      }),
    ),
  };
  const dataSource = {
    transaction: vi.fn((run: (manager: unknown) => Promise<unknown>) =>
      Promise.resolve(run(manager)),
    ),
    query: vi.fn(),
  };
  const auth = {
    createAccountInTransaction: vi.fn(() =>
      Promise.resolve().then(() => {
        if (options.accountError) throw options.accountError;
        return USER_ID;
      }),
    ),
  };
  const service = instantiate(WorkspacesService, [dataSource, auth]);
  return { service, dataSource, manager, auth, calls };
}

describe("WorkspacesService.createInstitutionAdmin", () => {
  it("creates the account, profile name, and active institution admin in one transaction", async () => {
    const harness = createWorkspaceHarness();

    const member = await harness.service.createInstitutionAdmin({
      institutionId: INSTITUTION_ID,
      displayName: "  Siti Rahma  ",
      email: "  Siti.Rahma@Example.Go.Id ",
      password: "rahasia-kuat",
    });

    expect(harness.dataSource.transaction).toHaveBeenCalledOnce();
    expect(harness.auth.createAccountInTransaction).toHaveBeenCalledWith(expect.anything(), {
      displayName: "Siti Rahma",
      email: "siti.rahma@example.go.id",
      password: "rahasia-kuat",
    });
    expect(harness.manager.query).toHaveBeenCalledWith(expect.stringContaining("for update"), [
      INSTITUTION_ID,
    ]);
    const membership = harness.calls.find((call) =>
      call.sql.includes("insert into public.institution_members"),
    );
    expect(membership?.params).toEqual([INSTITUTION_ID, USER_ID]);
    expect(member).toMatchObject({
      id: MEMBER_ID,
      userId: USER_ID,
      email: "siti.rahma@example.go.id",
      displayName: "Siti Rahma",
      role: "institution_admin",
      status: "active",
    });
  });

  it("rejects an inactive institution before creating the account", async () => {
    const harness = createWorkspaceHarness({
      institution: { id: INSTITUTION_ID, name: "Dinas Kominfo", status: "inactive" },
    });

    await expect(
      harness.service.createInstitutionAdmin({
        institutionId: INSTITUTION_ID,
        displayName: "Siti Rahma",
        email: "siti.rahma@example.go.id",
        password: "rahasia-kuat",
      }),
    ).rejects.toMatchObject({ status: 409, code: "INSTITUTION_INACTIVE" });
    expect(harness.auth.createAccountInTransaction).not.toHaveBeenCalled();
  });

  it("returns not found for an unknown or malformed institution id", async () => {
    const missing = createWorkspaceHarness({ institution: null });
    await expect(
      missing.service.createInstitutionAdmin({
        institutionId: INSTITUTION_ID,
        displayName: "Siti Rahma",
        email: "siti.rahma@example.go.id",
        password: "rahasia-kuat",
      }),
    ).rejects.toMatchObject({ status: 404, code: "INSTITUTION_NOT_FOUND" });

    const malformed = createWorkspaceHarness();
    await expect(
      malformed.service.createInstitutionAdmin({
        institutionId: "not-a-uuid",
        displayName: "Siti Rahma",
        email: "siti.rahma@example.go.id",
        password: "rahasia-kuat",
      }),
    ).rejects.toMatchObject({ status: 404, code: "INSTITUTION_NOT_FOUND" });
    expect(malformed.dataSource.transaction).not.toHaveBeenCalled();
  });

  it("rejects a blank display name before opening a transaction", async () => {
    const harness = createWorkspaceHarness();

    await expect(
      harness.service.createInstitutionAdmin({
        institutionId: INSTITUTION_ID,
        displayName: "   ",
        email: "siti.rahma@example.go.id",
        password: "rahasia-kuat",
      }),
    ).rejects.toMatchObject({ status: 400, code: "INVALID_DISPLAY_NAME" });
    expect(harness.dataSource.transaction).not.toHaveBeenCalled();
  });

  it("maps a concurrent case-insensitive email conflict to ACCOUNT_EXISTS", async () => {
    const harness = createWorkspaceHarness({
      accountError: Object.assign(new Error("duplicate key"), {
        code: "23505",
        constraint: "users_email_key",
      }),
    });

    await expect(
      harness.service.createInstitutionAdmin({
        institutionId: INSTITUTION_ID,
        displayName: "Siti Rahma",
        email: "SITI.RAHMA@example.go.id",
        password: "rahasia-kuat",
      }),
    ).rejects.toMatchObject({ status: 409, code: "ACCOUNT_EXISTS" });
    expect(harness.manager.query).not.toHaveBeenCalledWith(
      expect.stringContaining("insert into public.institution_members"),
      expect.anything(),
    );
  });

  it("propagates membership storage failure so the surrounding transaction rolls back", async () => {
    const harness = createWorkspaceHarness({
      membershipError: new Error("membership storage unavailable"),
    });

    await expect(
      harness.service.createInstitutionAdmin({
        institutionId: INSTITUTION_ID,
        displayName: "Siti Rahma",
        email: "siti.rahma@example.go.id",
        password: "rahasia-kuat",
      }),
    ).rejects.toThrow("membership storage unavailable");
    expect(harness.dataSource.transaction).toHaveBeenCalledOnce();
  });
});

describe("AuthService.createAccountInTransaction", () => {
  function createAuthHarness(existingEmail = false) {
    const calls: Array<{ sql: string; params: unknown[] }> = [];
    const manager = {
      query: vi.fn((sql: string, params: unknown[]) =>
        Promise.resolve().then(() => {
          calls.push({ sql, params });
          if (sql.includes("select id from auth.users")) {
            return existingEmail ? [{ id: USER_ID }] : [];
          }
          if (sql.includes("insert into auth.users")) return [{ id: USER_ID }];
          return [];
        }),
      ),
    };
    const service = instantiate(AuthService, [
      { transaction: vi.fn() },
      { getOrThrow: () => ({}) },
    ]);
    return { service, manager, calls };
  }

  async function createAccount(
    service: AuthService,
    manager: unknown,
    input: Parameters<AuthService["createAccountInTransaction"]>[1],
  ): Promise<string> {
    const method: unknown = Reflect.get(service, "createAccountInTransaction");
    if (typeof method !== "function") throw new Error("createAccountInTransaction tidak tersedia");
    const result: unknown = await Reflect.apply(method, service, [manager, input]);
    if (typeof result !== "string") throw new Error("Hasil pembuatan akun bukan teks");
    return result;
  }

  it("stores the normalized email and supplied profile name", async () => {
    const harness = createAuthHarness();

    const id = await createAccount(harness.service, harness.manager, {
      email: "  ADMIN@Example.Go.Id ",
      password: "rahasia-kuat",
      displayName: "Admin Instansi",
    });

    expect(id).toBe(USER_ID);
    const accountInsert = harness.calls.find((call) => call.sql.includes("insert into auth.users"));
    expect(accountInsert?.params[0]).toBe("admin@example.go.id");
    expect(typeof accountInsert?.params[1]).toBe("string");
    expect(accountInsert?.params[1]).not.toBe("rahasia-kuat");
    const profileInsert = harness.calls.find((call) =>
      call.sql.includes("insert into public.profiles"),
    );
    expect(profileInsert?.params).toEqual([USER_ID, "admin@example.go.id", "Admin Instansi"]);
  });

  it("rejects an existing email without touching the old account", async () => {
    const harness = createAuthHarness(true);

    await expect(
      createAccount(harness.service, harness.manager, {
        email: "ADMIN@example.go.id",
        password: "rahasia-kuat",
        displayName: "Admin Instansi",
      }),
    ).rejects.toBeInstanceOf(AppError);
    expect(harness.calls.some((call) => call.sql.includes("insert into auth.users"))).toBe(false);
  });
});
