import { defineModule } from "../common/nest-module";
import { StorageService } from "./storage.service";

export const StorageModule = defineModule("StorageModule", {
  providers: [StorageService],
  exports: [StorageService],
});
