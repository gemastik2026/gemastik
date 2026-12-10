import { ConfigService } from "@nestjs/config";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { PpidMcpConfig } from "../core/config.js";
import { PpidClient } from "../ppid/client.js";
import { createContractValidators, type PpidContractValidators } from "../ppid/contracts.js";
import { createPpidMcpServer } from "../ppid/server.js";

export const PPID_CONTRACTS = Symbol("PPID_CONTRACTS");
export const PPID_MCP_SERVER_FACTORY = Symbol("PPID_MCP_SERVER_FACTORY");

export function createPpidClient(config: PpidMcpConfig): PpidClient {
  return new PpidClient({
    baseUrl: config.ppidApiInternalUrl,
    token: config.ppidIntegrationToken,
    requestTimeoutMs: config.requestTimeoutMs,
  });
}

export const ppidMcpProviders = [
  {
    provide: PpidClient,
    inject: [ConfigService],
    useFactory: (configService: ConfigService): PpidClient =>
      createPpidClient(configService.getOrThrow<PpidMcpConfig>("app")),
  },
  {
    provide: PPID_CONTRACTS,
    inject: [ConfigService],
    useFactory: (configService: ConfigService): PpidContractValidators => {
      const config = configService.getOrThrow<PpidMcpConfig>("app");
      return createContractValidators({
        mcpContractPath: config.mcpContractPath,
        integrationContractPath: config.integrationContractPath,
      });
    },
  },
  {
    provide: PPID_MCP_SERVER_FACTORY,
    inject: [PpidClient, PPID_CONTRACTS],
    useFactory: (client: PpidClient, contracts: PpidContractValidators) => (): Promise<McpServer> =>
      Promise.resolve(createPpidMcpServer(client, contracts)),
  },
];
