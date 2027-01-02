import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";

const databaseFile = process.env["PPID_TEST_DATABASE_FILE"];
if (databaseFile && existsSync(databaseFile)) {
  process.env["DATABASE_URL"] = readFileSync(databaseFile, "utf8").trim();
}

process.env["ENVIRONMENT"] = "test";
process.env["NODE_ENV"] = "test";
process.env["SECRET_KEY"] = "xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx";
process.env["CORS_ORIGINS"] = "http://testserver";
process.env["COOKIE_SECURE"] = "false";
process.env["COOKIE_SAMESITE"] = "strict";
process.env["ACCESS_TOKEN_EXPIRE_MINUTES"] = "30";
process.env["PPID_INTEGRATION_TOKEN"] = "integration-test-token-with-at-least-32-chars";
process.env["PPID_INTEGRATION_RATE_PER_MINUTE"] = "1000";
process.env["PPID_INTEGRATION_BURST"] = "1000";
process.env["FIRST_ADMIN_USERNAME"] = "admin-test";
process.env["FIRST_ADMIN_PASSWORD"] = "password-test-123";

const uploadDir = mkdtempSync(join(tmpdir(), "ppid-api-upload-"));
process.env["UPLOAD_DIR"] = uploadDir;
mkdirSync(uploadDir, { recursive: true });
let uploadDirCleaned = false;
function cleanupUploadDir(): void {
  if (uploadDirCleaned) return;
  uploadDirCleaned = true;
  try {
    rmSync(uploadDir, { recursive: true, force: true });
  } catch (error) {
    process.stderr.write(`PPID upload cleanup warning: ${String(error)}\n`);
  }
}
afterAll(cleanupUploadDir);
process.once("exit", cleanupUploadDir);
