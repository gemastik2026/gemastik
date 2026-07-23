import { loadConfig } from "./core/config.js";
import { createLogger } from "./core/log.js";
import { ServerRegistry } from "./core/registry.js";
import { createMcpRuntime } from "./core/runtime.js";
import { PpidClient } from "./servers/ppid/client.js";
import { createPpidRegistration } from "./servers/ppid/server.js";
const config = loadConfig();
const logger = createLogger(config.logLevel);
const registry = new ServerRegistry();
if (config.ppidIntegrationToken) {
    const ppidClient = new PpidClient({
        baseUrl: config.ppidApiBaseUrl,
        token: config.ppidIntegrationToken,
    });
    registry.register(createPpidRegistration(ppidClient));
}
const runtime = createMcpRuntime({
    registry,
    internalToken: config.internalToken,
    requestTimeoutMs: config.requestTimeoutMs,
    logger,
});
const server = await runtime.listen(config.port);
logger({ event: "started" });
process.once("SIGINT", async () => {
    logger({ event: "shutdown" });
    await runtime.close(config.shutdownGraceMs);
});
process.once("SIGTERM", async () => {
    logger({ event: "shutdown" });
    await runtime.close(config.shutdownGraceMs);
});
// Keep the event loop alive via the HTTP server
export { server };
