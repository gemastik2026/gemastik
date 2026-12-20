import { Body, Controller, Get, Headers, HttpCode, Param, Post, UseGuards } from "@nestjs/common";
import { IntegrationTokenGuard } from "../auth/integration-token.guard";
import { DraftRequestDto, StatusRequestDto } from "./applications.dto";
import { ApplicationsService } from "./applications.service";

@Controller("integration/v1")
@UseGuards(IntegrationTokenGuard)
export class IntegrationController {
  constructor(private readonly applications: ApplicationsService) {}

  @Get("services")
  services() {
    return this.applications.listServices();
  }

  @Get("services/:service_code/requirements")
  requirements(@Param("service_code") serviceCode: string) {
    return this.applications.requirements(serviceCode);
  }

  @Post("status")
  @HttpCode(200)
  status(@Body() body: StatusRequestDto) {
    return this.applications.lookupStatus(body);
  }

  @Post(":service_code/validate")
  @HttpCode(200)
  validate(@Param("service_code") serviceCode: string, @Body() body: DraftRequestDto) {
    return this.applications.validate(serviceCode, body);
  }

  @Post(":service_code/reconcile")
  @HttpCode(200)
  reconcile(
    @Param("service_code") serviceCode: string,
    @Body() body: { idempotency_key?: string | undefined },
  ) {
    return this.applications.reconcile(serviceCode, body.idempotency_key ?? "");
  }

  @Post(":service_code")
  @HttpCode(200)
  submit(
    @Param("service_code") serviceCode: string,
    @Body() body: DraftRequestDto,
    @Headers("idempotency-key") idempotencyKey: string | undefined,
  ) {
    return this.applications.submit(serviceCode, body, idempotencyKey);
  }
}
