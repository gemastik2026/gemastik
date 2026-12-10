import { Controller, Get } from "@nestjs/common";

@Controller("api/health")
export class HealthController {
  @Get()
  health() {
    return { status: "ok" };
  }
}

@Controller()
export class RootController {
  @Get()
  root() {
    return { message: "Portal PPID API berjalan" };
  }
}
