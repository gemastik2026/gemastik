import { defineModule } from "../common/nest-module";
import { UploadsService } from "./uploads.service";

export const UploadsModule = defineModule("UploadsModule", {
  providers: [UploadsService],
  exports: [UploadsService],
});
