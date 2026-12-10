import { Module } from "@nestjs/common";
import { ApplicationsModule } from "../applications/applications.module";
import { IntegrationTokenGuard } from "../auth/guards";
import { IntegrationController } from "./integration.controller";

@Module({
  imports: [ApplicationsModule],
  controllers: [IntegrationController],
  providers: [IntegrationTokenGuard],
})
// eslint-disable-next-line @typescript-eslint/no-extraneous-class -- NestJS module metadata carrier
export class IntegrationModule {}
