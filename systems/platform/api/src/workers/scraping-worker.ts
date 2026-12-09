import "reflect-metadata";
import { ScrapingWorkerService } from "./scraping-worker.service";
import { runWorker } from "./worker-runtime";

void runWorker("scraping", (app) => {
  const worker = app.get(ScrapingWorkerService);
  return () => worker.tick();
}).catch((error: unknown) => {
  process.stderr.write(
    `${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
  );
  process.exitCode = 1;
});
