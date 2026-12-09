import { createOwnerScopedCutoverPorts } from "./owner-scoped-resource-cutover";
import { verifyOwnerScopedResources } from "@/lib/knowledge/cutover";

export async function main(): Promise<void> {
  await verifyOwnerScopedResources(createOwnerScopedCutoverPorts());
  console.log("Owner-scoped resource verification passed.");
}

if (process.argv[1]?.endsWith("verify-owner-scoped-resources.ts")) {
  main().catch((error: unknown) => {
    console.error(
      error instanceof Error ? error.message : "Owner-scoped resource verification failed",
    );
    process.exitCode = 1;
  });
}
