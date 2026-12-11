import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { StorageModule } from "../storage/storage.module";
import { ConversationsController } from "./conversations.controller";
import { ConversationsService } from "./conversations.service";
import { OllamaService } from "./ollama.service";

@Module({
  imports: [AuthModule, StorageModule],
  controllers: [ConversationsController],
  providers: [ConversationsService, OllamaService],
  exports: [ConversationsService],
})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class -- NestJS module metadata carrier
export class ConversationsModule {}
