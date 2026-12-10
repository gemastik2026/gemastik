import { Module } from "@nestjs/common";
import { UploadsService } from "./uploads.service";

@Module({
  providers: [UploadsService],
  exports: [UploadsService],
})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class -- NestJS module metadata carrier
export class UploadsModule {}
