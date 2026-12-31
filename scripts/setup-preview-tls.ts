import { execFileSync } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import process from "node:process";
import { atomicWriteJson } from "./ephemeral-staging/util.ts";

function run(command: string, args: readonly string[], inherit = false): string {
  return execFileSync(command, [...args], {
    encoding: "utf8",
    stdio: inherit ? ["ignore", "inherit", "inherit"] : ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

const REMOTE_INSTALL_SCRIPT = [
  "import json, os, stat, sys, tempfile",
  "payload = json.load(sys.stdin)",
  "if not isinstance(payload, dict) or payload.get('schemaVersion') != 1:",
  "    raise SystemExit('payload TLS tidak valid')",
  "cert = payload.get('cert')",
  "key = payload.get('key')",
  "if not isinstance(cert, str) or 'BEGIN CERTIFICATE' not in cert:",
  "    raise SystemExit('sertifikat tidak valid')",
  "if not isinstance(key, str) or 'PRIVATE KEY' not in key:",
  "    raise SystemExit('kunci privat tidak valid')",
  "root = os.path.join(os.path.expanduser('~'), '.gemastik', 'secrets', 'tls')",
  "os.makedirs(root, mode=0o700, exist_ok=True)",
  "os.chmod(root, 0o700)",
  "written = []",
  "for name, content in (('preview.crt', cert), ('preview.key', key)):",
  "    target = os.path.join(root, name)",
  "    if not os.path.abspath(target).startswith(os.path.abspath(root) + os.sep):",
  "        raise SystemExit('target TLS keluar direktori')",
  "    fd, tmp = tempfile.mkstemp(prefix='.preview-', dir=root)",
  "    try:",
  "        os.fchmod(fd, 0o600)",
  "        with os.fdopen(fd, 'w', encoding='utf-8') as handle:",
  "            handle.write(content if content.endswith('\\n') else content + '\\n')",
  "            handle.flush()",
  "            os.fsync(handle.fileno())",
  "        os.replace(tmp, target)",
  "        os.chmod(target, 0o600)",
  "    except BaseException:",
  "        try: os.unlink(tmp)",
  "        except OSError: pass",
  "        raise",
  "    written.append(target)",
  "print(json.dumps({'ok': True, 'files': written}))",
].join("\n");

function caTrustedOnWindows(caCertFile: string): boolean {
  try {
    const certificate = new X509Certificate(readFileSync(caCertFile));
    const thumbprint = certificate.fingerprint.replace(/:/g, "").toLowerCase();
    execFileSync("certutil", ["-user", "-store", "Root", thumbprint], {
      stdio: ["ignore", "ignore", "ignore"],
      windowsHide: true,
    });
    return true;
  } catch {
    return false;
  }
}

function installLocalCa(): void {
  let installError: unknown = null;
  try {
    run("mkcert", ["-install"], true);
    return;
  } catch (error) {
    installError = error;
  }
  if (process.platform === "win32") {
    const caRoot = run("mkcert", ["-CAROOT"]).trim();
    if (caRoot.length > 0 && caTrustedOnWindows(path.join(caRoot, "rootCA.pem"))) {
      return;
    }
  }
  throw installError instanceof Error ? installError : new Error("Gagal mempercayai CA mkcert");
}

function certNeedsRenewal(certFile: string, keyFile: string, now = Date.now()): boolean {
  if (!existsSync(certFile) || !existsSync(keyFile)) return true;
  try {
    const certificate = new X509Certificate(readFileSync(certFile));
    const validTo = Date.parse(certificate.validTo);
    if (!Number.isFinite(validTo)) return true;
    const validFrom = Date.parse(certificate.validFrom);
    if (Number.isFinite(validFrom) && validFrom > now) return true;
    return validTo - now < 30 * 24 * 60 * 60 * 1000;
  } catch {
    return true;
  }
}

function main(): void {
  const sshHost = process.env["GEMASTIK_PREVIEW_SSH_HOST"] ?? "ai-server";
  const tlsDir =
    process.env["GEMASTIK_PREVIEW_TLS_DIR"] ?? path.join(homedir(), ".gemastik-preview", "tls");
  const certFile = path.join(tlsDir, "preview.crt");
  const keyFile = path.join(tlsDir, "preview.key");
  const metadataFile = path.join(tlsDir, "preview.meta.json");
  mkdirSync(tlsDir, { recursive: true, mode: 0o700 });
  installLocalCa();
  const stale = certNeedsRenewal(certFile, keyFile);
  if (stale) {
    run(
      "mkcert",
      ["-cert-file", certFile, "-key-file", keyFile, "*.preview.localhost", "preview.localhost"],
      true,
    );
  }
  const certificateText = readFileSync(certFile, "utf8");
  const keyText = readFileSync(keyFile, "utf8");
  const certificate = new X509Certificate(certificateText);
  const payload = JSON.stringify({
    schemaVersion: 1,
    cert: certificateText,
    key: keyText,
  });
  const scriptArg = `python3 -c ${shellQuote(REMOTE_INSTALL_SCRIPT)}`;
  const output = execFileSync(
    "ssh",
    [
      "-T",
      "-o",
      "BatchMode=yes",
      "-o",
      "ClearAllForwardings=yes",
      "-o",
      "ForwardAgent=no",
      "-o",
      "RequestTTY=no",
      sshHost,
      scriptArg,
    ],
    { input: payload, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] },
  );
  let parsed: unknown;
  try {
    parsed = JSON.parse(output.trim()) as unknown;
  } catch {
    throw new Error("Respons pemasangan TLS host tidak valid");
  }
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    !("ok" in parsed) ||
    parsed.ok !== true ||
    !("files" in parsed) ||
    !Array.isArray(parsed.files)
  ) {
    throw new Error("Respons pemasangan TLS host tidak sesuai kontrak");
  }
  const metadata = {
    schemaVersion: 1,
    host: sshHost,
    subject: certificate.subject,
    validFrom: certificate.validFrom,
    validTo: certificate.validTo,
    fingerprint256: certificate.fingerprint256,
    renewed: stale,
    updatedAt: new Date().toISOString(),
    localCertFile: certFile,
    localKeyFile: keyFile,
    localKeyMtime: statSync(keyFile).mtime.toISOString(),
  };
  atomicWriteJson(metadataFile, metadata, 0o600);
  process.stdout.write(
    `Sertifikat preview terpasang; berlaku sampai ${metadata.validTo}; CA privat tetap di laptop. Metadata: ${metadataFile}\n`,
  );
}

try {
  main();
} catch (error) {
  process.stderr.write(
    `[setup-preview-tls] ${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exitCode = 1;
}
