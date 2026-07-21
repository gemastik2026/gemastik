import { bootstrapPlatformAdmin } from "@/lib/bootstrap/platform-admin";

export async function runBootstrap(rawEmail = process.argv[2]) {
  const result = await bootstrapPlatformAdmin(rawEmail);
  process.stdout.write(`${result.email} ${result.invited ? "invited" : "promoted"}\n`);
}

if (process.argv[1]?.endsWith("bootstrap-platform-admin.ts")) {
  void runBootstrap().catch(() => {
    process.stderr.write("Bootstrap failed.\n");
    process.exitCode = 1;
  });
}
