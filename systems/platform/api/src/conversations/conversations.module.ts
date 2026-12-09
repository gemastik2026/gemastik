import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { ConversationsController } from "./conversations.controller";
import { ConversationsService } from "./conversations.service";
import { OllamaService } from "./ollama.service";

@Module({
  imports: [AuthModule],
  controllers: [ConversationsController],
  providers: [ConversationsService, OllamaService],
  exports: [ConversationsService],
})
export class ConversationsModule {}
