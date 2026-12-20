import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { loadConfig } from "./core/config.js";
import { McpModule } from "./mcp/mcp.module.js";

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      load: [() => ({ app: loadConfig(process.env) })],
    }),
    McpModule,
  ],
})
export class AppModule {}
