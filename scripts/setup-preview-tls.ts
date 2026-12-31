import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import process from "node:process";
import { randomBytes } from "node:crypto";

function run(command: string, args: readonly string[], inherit = false): void {
  execFileSync(command, [...args], {
    stdio: inherit ? "inherit" : ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
}

function main(): void {
  const sshHost = process.env["GEMASTIK_PREVIEW_SSH_HOST"] ?? "ai-server";
  const tlsDir =
    process.env["GEMASTIK_PREVIEW_TLS_DIR"] ?? path.join(homedir(), ".gemastik-preview", "tls");
  const certFile = path.join(tlsDir, "preview.crt");
  const keyFile = path.join(tlsDir, "preview.key");
  mkdirSync(tlsDir, { recursive: true, mode: 0o700 });
  run("mkcert", ["-install"], true);
  const stale =
    !existsSync(certFile) ||
    !existsSync(keyFile) ||
    Date.now() - statSync(keyFile).mtimeMs > 60 * 24 * 60 * 60 * 1000;
  if (stale) {
    run(
      "mkcert",
      ["-cert-file", certFile, "-key-file", keyFile, "*.preview.localhost", "preview.localhost"],
      true,
    );
  }
  const suffix = randomBytes(8).toString("hex");
  const remoteCert = `/tmp/gemastik-preview-${suffix}.crt`;
  const remoteKey = `/tmp/gemastik-preview-${suffix}.key`;
  run("scp", ["-q", certFile, `${sshHost}:${remoteCert}`]);
  run("scp", ["-q", keyFile, `${sshHost}:${remoteKey}`]);
  const remote = [
    "set -euo pipefail",
    `trap 'rm -f ${remoteCert} ${remoteKey}' EXIT`,
    "sudo install -d -m 0750 -o root -g root /etc/gemastik-preview/tls",
    `sudo install -m 0644 -o root -g root ${remoteCert} /etc/gemastik-preview/tls/preview.crt`,
    `sudo install -m 0640 -o root -g gemastik-preview ${remoteKey} /etc/gemastik-preview/tls/preview.key`,
    "openssl x509 -in /etc/gemastik-preview/tls/preview.crt -noout -subject -dates",
  ].join("\n");
  execFileSync("ssh", ["-o", "BatchMode=yes", sshHost, remote], { stdio: "inherit" });
  process.stdout.write("Sertifikat preview terpasang; CA privat tetap di laptop.\n");
}

try {
  main();
} catch (error) {
  process.stderr.write(
    `[setup-preview-tls] ${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exitCode = 1;
}
