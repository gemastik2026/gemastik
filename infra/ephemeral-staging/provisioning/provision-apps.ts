import process from "node:process";
import { fail, parseArgs } from "../scripts/lib/contracts.ts";
import { PROFILE_NAMES, loadConfig } from "./config.ts";
import type { ProfileName } from "./config.ts";
import { createSshHostVerifierStore } from "./host-store.ts";
import { startProvisioningServer } from "./server.ts";

const USAGE = [
  "Pemakaian: node provisioning/provision-apps.ts [--profile <acceptance|release>] [--port <0-65535>]",
  "",
  "Menjalankan server loopback 127.0.0.1 lokal untuk mendaftarkan lima GitHub App",
  "pada profil penerimaan atau rilis single-public lewat manifest resmi GitHub",
  "dengan nama unik pendek (v1/jit/s1/p1), memverifikasi instalasi selected",
  "repositories dan gate API read-only kebijakan branch main pada tiap Environment,",
  "lalu menulis variabel dan secret environment melalui gh hanya untuk profil yang",
  "dipilih. Kunci privat hanya berada di memori proses dan tidak pernah dicetak",
  "atau ditulis ke berkas. App lama tidak diadopsi atau dihapus.",
  "",
  "App verifier bersifat host-only: kredensialnya tidak ditulis ke environment",
  "GitHub Actions dan kunci plaintext tidak ditampilkan. Kunci ditulis aman ke host",
  "supervisor melalui SSH ke berkas kredensial user ~/.gemastik/secrets/nightly/verifier-app.*.",
  "",
  "Opsi:",
  "  --profile <nama>  Profil target: " + PROFILE_NAMES.join(" atau ") + " (bawaan: acceptance)",
  "  --port <angka>    Port loopback (bawaan 0 untuk port acak)",
  "  --help            Tampilkan bantuan ini",
].join("\n");

function parsePort(args: ReadonlyMap<string, string | true>): number {
  const value = args.get("port") ?? "0";
  if (typeof value !== "string" || !/^(?:0|[1-9][0-9]{0,4})$/.test(value)) {
    fail("Argumen --port wajib bilangan bulat 0-65535");
  }
  const port = Number(value);
  if (port < 0 || port > 65535) fail("Argumen --port wajib bilangan bulat 0-65535");
  return port;
}

function parseProfile(args: ReadonlyMap<string, string | true>): ProfileName {
  const value = args.get("profile") ?? "acceptance";
  if (typeof value !== "string" || (value !== "acceptance" && value !== "release")) {
    fail(`Argumen --profile wajib salah satu dari: ${PROFILE_NAMES.join(", ")}`);
  }
  return value;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  for (const key of args.keys()) {
    if (key !== "port" && key !== "profile" && key !== "help") {
      fail(`Argumen tidak dikenal: --${key}`);
    }
  }
  if (args.has("help")) {
    process.stdout.write(`${USAGE}\n`);
    return;
  }
  const profile = parseProfile(args);
  const config = loadConfig(profile);
  const instance = await startProvisioningServer({
    port: parsePort(args),
    profile,
    storeHostVerifier: createSshHostVerifierStore(),
  });
  process.stdout.write(
    `[provisioning] Profil ${config.profile} target ${config.repository.fullName}. Buka ${instance.url} di browser lokal untuk lima App: ${config.apps
      .map((app) => app.name)
      .join(", ")}\n`,
  );
  let closing = false;
  const stop = async (code = 0): Promise<void> => {
    if (closing) return;
    closing = true;
    await instance.close();
    process.exitCode = code;
  };
  process.once("SIGINT", () => {
    void stop(130);
  });
  process.once("SIGTERM", () => {
    void stop(143);
  });
  await instance.completion;
  const pendingHost = instance.records.filter((record) => record.status === "pending-host");
  if (pendingHost.length > 0) {
    process.stdout.write(
      `[provisioning] Verifikasi API selesai, tetapi pemasangan host masih pending untuk: ${pendingHost
        .map((record) => record.app.name)
        .join(
          ", ",
        )}. Tidak ada kunci host yang disimpan ke GitHub dan provisioning belum lengkap.\n`,
    );
  } else {
    process.stdout.write("[provisioning] Semua lima GitHub App selesai diprovisioning.\n");
  }
  await stop(0);
}

void main().catch((error: unknown) => {
  process.stderr.write(
    `[provisioning] ${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exitCode = 1;
});
