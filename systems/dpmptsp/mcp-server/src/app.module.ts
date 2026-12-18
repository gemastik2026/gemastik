import { defineModule } from "./common/nest-module";
import { ConfigModule } from "@nestjs/config";
import { loadConfig } from "./core/config";
import { McpModule } from "./mcp/mcp.module";

export const AppModule = defineModule("AppModule", {
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      load: [() => ({ mcp: loadConfig(process.env) })],
    }),
    McpModule,
  ],
});
