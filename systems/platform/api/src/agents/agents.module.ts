import { defineModule } from "../common/nest-module";
import { AgentsController } from "./agents.controller";
import { AgentsService } from "./agents.service";

export const AgentsModule = defineModule("AgentsModule", {
  controllers: [AgentsController],
  providers: [AgentsService],
  exports: [AgentsService],
});
