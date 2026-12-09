import "reflect-metadata";
import { AttachmentWorkerService } from "./attachment-worker.service";
import { runWorker } from "./worker-runtime";

void runWorker("attachment", (app) => {
  const worker = app.get(AttachmentWorkerService);
  return () => worker.tick();
}).catch((error: unknown) => {
  process.stderr.write(
    `${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
  );
  process.exitCode = 1;
});
