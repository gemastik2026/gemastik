import { Module } from "@nestjs/common";
import { DocumentsService } from "./documents.service";

@Module({
  providers: [DocumentsService],
  exports: [DocumentsService],
})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class -- NestJS module metadata carrier
export class DocumentsModule {}
