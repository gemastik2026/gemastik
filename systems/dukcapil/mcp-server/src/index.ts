import { loadConfig } from "./core/config.js";
import { createLogger } from "./core/log.js";
import { createInstitutionMcpRuntime } from "./core/runtime.js";
import { InstitutionApiClient } from "./institution/client.js";
import { DUKCAPIL_CONFIG, createInstitutionMcpServer } from "./institution/server.js";

const config = loadConfig();
const logger = createLogger(config.logLevel);
const client = new InstitutionApiClient({
  baseUrl: config.apiInternalUrl,
  token: config.integrationToken,
  requestTimeoutMs: config.requestTimeoutMs,
});
const runtime = createInstitutionMcpRuntime({
  createServer: () => Promise.resolve(createInstitutionMcpServer(client, DUKCAPIL_CONFIG)),
  readiness: (signal) => client.ready(signal),
  accessTokens: config.accessTokens,
  rateLimitPerMinute: config.rateLimitPerMinute,
  allowedOrigins: config.allowedOrigins,
  logger,
});
const server = await runtime.listen(config.port);
logger({ event: "started" });
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.once(signal, () => {
    logger({ event: "shutdown" });
    void runtime.close(config.shutdownGraceMs);
  });
export { server };
