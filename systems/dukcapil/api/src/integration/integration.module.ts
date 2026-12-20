import { Module } from "@nestjs/common";
import { ApplicationsModule } from "../applications/applications.module";
import { IntegrationTokenGuard } from "../auth/guards";
import { IntegrationController } from "./integration.controller";

@Module({
  imports: [ApplicationsModule],
  controllers: [IntegrationController],
  providers: [IntegrationTokenGuard],
})
export class IntegrationModule {}
