import { loadConfig } from "./core/config.js";
import { createLogger } from "./core/log.js";
import { createContractValidators } from "./ppid/contracts.js";
import { createPpidMcpRuntime } from "./core/runtime.js";
import { PpidClient } from "./ppid/client.js";
import { createPpidMcpServer } from "./ppid/server.js";

const config = loadConfig();
const logger = createLogger(config.logLevel);
const contracts = createContractValidators({
  mcpContractPath: config.mcpContractPath,
  integrationContractPath: config.integrationContractPath,
});
const ppidClient = new PpidClient({
  baseUrl: config.ppidApiInternalUrl,
  token: config.ppidIntegrationToken,
  requestTimeoutMs: config.requestTimeoutMs,
  contracts,
});
const runtime = createPpidMcpRuntime({
  createServer: () => Promise.resolve(createPpidMcpServer(ppidClient, contracts)),
  readiness: (signal) => ppidClient.ready(signal),
  accessTokens: config.accessTokens,
  rateLimitPerMinute: config.rateLimitPerMinute,
  allowedOrigins: config.allowedOrigins,
  logger,
});

const server = await runtime.listen(config.port);
logger({ event: "started" });

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    logger({ event: "shutdown" });
    void runtime.close(config.shutdownGraceMs);
  });
}

export { server };
