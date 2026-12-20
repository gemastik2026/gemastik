import { hash as argonHash } from "argon2";
import type { DataSource } from "typeorm";
import { QueryFailedError } from "typeorm";
import { isRecord } from "../common/value";
import { hasInvalidUsernameCharacter } from "../common/date-ticket";

export type BootstrapOptions = {
  username?: string | undefined;
  password?: string | undefined;
  environment: "development" | "test" | "production";
};

function validateCredentials(usernameValue: string, password: string): void {
  const username = usernameValue.trim();
  if (!username || username.length > 100) {
    throw new Error("FIRST_ADMIN_USERNAME wajib diisi dan maksimal 100 karakter");
  }
  if (hasInvalidUsernameCharacter(username)) {
    throw new Error("FIRST_ADMIN_USERNAME mengandung karakter tidak valid");
  }
  if (password.length < 8) {
    throw new Error("FIRST_ADMIN_PASSWORD minimal 8 karakter");
  }
  if (Buffer.byteLength(password, "utf8") > 72) {
    throw new Error("FIRST_ADMIN_PASSWORD maksimal 72 byte");
  }
}

export async function ensureFirstAdmin(
  dataSource: DataSource,
  options: BootstrapOptions,
): Promise<"created" | "preserved" | "skipped"> {
  if (Boolean(options.username) !== Boolean(options.password)) {
    throw new Error("FIRST_ADMIN_USERNAME dan FIRST_ADMIN_PASSWORD harus diatur bersama");
  }

  const rows = await dataSource.query<Array<{ count: string }>>(
    "SELECT COUNT(*)::text AS count FROM ppid.users",
  );
  const count = rows[0]?.count ?? "0";
  if (Number(count) > 0) return "preserved";

  if (!options.username || !options.password) {
    const message =
      "Database belum memiliki admin; atur FIRST_ADMIN_USERNAME dan FIRST_ADMIN_PASSWORD";
    if (options.environment === "production") throw new Error(message);
    process.stderr.write(`PPID bootstrap warning: ${message}\n`);
    return "skipped";
  }

  validateCredentials(options.username, options.password);
  const username = options.username.trim();
  const hashedPassword = await argonHash(options.password, {
    type: 2,
    memoryCost: 19_456,
    timeCost: 2,
    parallelism: 1,
  });

  try {
    await dataSource.query("INSERT INTO ppid.users (username, hashed_password) VALUES ($1, $2)", [
      username,
      hashedPassword,
    ]);
    return "created";
  } catch (error) {
    if (error instanceof QueryFailedError) {
      const driver: unknown = error.driverError;
      if (isRecord(driver) && driver["code"] === "23505") return "preserved";
    }
    throw error;
  }
}
