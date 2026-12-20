import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const databaseFile = join(__dirname, ".database-url");
if (existsSync(databaseFile)) {
  process.env["DATABASE_URL"] = readFileSync(databaseFile, "utf8").trim();
}

process.env["ENVIRONMENT"] = "test";
process.env["NODE_ENV"] = "test";
process.env["SECRET_KEY"] = "test-secret-key-with-at-least-32-characters";
process.env["CORS_ORIGINS"] = "http://testserver";
process.env["COOKIE_SECURE"] = "false";
process.env["COOKIE_SAMESITE"] = "strict";
process.env["ACCESS_TOKEN_EXPIRE_MINUTES"] = "30";
process.env["PPID_INTEGRATION_TOKEN"] = "integration-test-token-with-at-least-32-chars";
process.env["PPID_INTEGRATION_RATE_PER_MINUTE"] = "1000";
process.env["PPID_INTEGRATION_BURST"] = "1000";
process.env["FIRST_ADMIN_USERNAME"] = "admin-test";
process.env["FIRST_ADMIN_PASSWORD"] = "password-test-123";
process.env["UPLOAD_DIR"] = join(tmpdir(), "ppid-api-tests");
mkdirSync(process.env["UPLOAD_DIR"], { recursive: true });
