import { defineModule } from "../common/nest-module";
import { ApplicationsModule } from "../applications/applications.module";
import { IntegrationTokenGuard } from "../auth/guards";
import { IntegrationController } from "./integration.controller";

export const IntegrationModule = defineModule("IntegrationModule", {
  imports: [ApplicationsModule],
  controllers: [IntegrationController],
  providers: [IntegrationTokenGuard],
});
