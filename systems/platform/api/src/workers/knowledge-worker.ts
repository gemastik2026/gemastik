import "reflect-metadata";
import { KnowledgeWorkerService } from "./knowledge-worker.service";
import { runWorker } from "./worker-runtime";

void runWorker("knowledge", (app) => {
  const worker = app.get(KnowledgeWorkerService);
  return () => worker.tick();
}).catch((error) => {
  process.stderr.write(
    `${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
  );
  process.exitCode = 1;
});
