import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpException,
  Param,
  Post,
  UseGuards,
} from "@nestjs/common";
import { catalogSummary, serviceDefinition, validateDraft } from "./catalog";
import { DraftRequestDto, StatusRequestDto } from "./integration.dto";
import { IntegrationTokenGuard } from "../auth/guards";
import { ApplicationsService } from "../applications/applications.service";

@Controller("integration/v1")
@UseGuards(IntegrationTokenGuard)
export class IntegrationController {
  constructor(private readonly applications: ApplicationsService) {}

  @Get("services")
  services() {
    return catalogSummary();
  }

  @Get("services/:serviceCode/requirements")
  requirements(@Param("serviceCode") serviceCode: string) {
    const service = serviceDefinition(serviceCode);
    if (!service) throw new HttpException("Layanan tidak ditemukan", 404);
    return service;
  }

  @Post(":serviceCode/validate")
  @HttpCode(200)
  validate(@Param("serviceCode") serviceCode: string, @Body() body: DraftRequestDto) {
    return validateDraft(serviceCode, body);
  }

  @Post("status")
  @HttpCode(200)
  status(@Body() body: StatusRequestDto) {
    return this.applications.lookupStatus(body);
  }

  @Post(":serviceCode/reconcile")
  @HttpCode(200)
  reconcile(
    @Param("serviceCode") serviceCode: string,
    @Body() body: { idempotency_key?: string | undefined },
  ) {
    return this.applications.reconcile(serviceCode, body.idempotency_key ?? "");
  }

  @Post(":serviceCode")
  @HttpCode(200)
  submit(
    @Param("serviceCode") serviceCode: string,
    @Body() body: DraftRequestDto,
    @Headers("idempotency-key") idempotencyKey?: string,
  ) {
    return this.applications.createApplication(serviceCode, body, idempotencyKey ?? "");
  }
}
