import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

export type ServerRegistration = {
  slug: string;
  createServer(context: { signal: AbortSignal }): Promise<McpServer>;
  readiness(signal: AbortSignal): Promise<boolean>;
};

export class ServerRegistry {
  #servers = new Map<string, ServerRegistration>();

  register(registration: ServerRegistration): void {
    if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(registration.slug)) {
      throw new Error(`Invalid server slug: ${registration.slug}`);
    }
    if (this.#servers.has(registration.slug)) {
      throw new Error(`Duplicate server slug: ${registration.slug}`);
    }
    this.#servers.set(registration.slug, registration);
  }

  get(slug: string): ServerRegistration | undefined {
    return this.#servers.get(slug);
  }

  list(): readonly ServerRegistration[] {
    return [...this.#servers.values()];
  }
}
