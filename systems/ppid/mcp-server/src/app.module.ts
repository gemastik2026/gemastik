import { defineModule } from "./common/nest-module.js";
import { ConfigModule } from "@nestjs/config";
import { loadConfig } from "./core/config.js";
import { McpModule } from "./mcp/mcp.module.js";

export const AppModule = defineModule("AppModule", {
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      load: [() => ({ app: loadConfig(process.env) })],
    }),
    McpModule,
  ],
});
