import { defineModule } from "../common/nest-module";
import { DocumentsService } from "./documents.service";

export const DocumentsModule = defineModule("DocumentsModule", {
  providers: [DocumentsService],
  exports: [DocumentsService],
});
