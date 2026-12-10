import { Inject, Injectable } from "@nestjs/common";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  DPMPTSP_CONFIG,
  createInstitutionMcpServer,
  type InstitutionClient,
} from "../institution/server";
import { INSTITUTION_CLIENT } from "./tokens";

@Injectable()
export class McpToolRegistry {
  constructor(@Inject(INSTITUTION_CLIENT) private readonly client: InstitutionClient) {}

  createServer(): McpServer {
    return createInstitutionMcpServer(this.client, DPMPTSP_CONFIG);
  }
}
