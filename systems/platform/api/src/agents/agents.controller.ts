import {
  Body,
  Controller,
  Get,
  Param,
  Put,
} from "@nestjs/common";
import {
  IsInt,
  IsString,
  MaxLength,
  Min,
  MinLength,
} from "class-validator";
import { Type } from "class-transformer";
import type { RequestActor } from "../common/actor";
import { CurrentActor } from "../common/current-actor.decorator";
import { requireInstitutionAdmin, requireWorkspace } from "../common/access";
import { AgentsService } from "./agents.service";

class SaveAgentDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedLockVersion!: number;

  @IsString()
  @MinLength(2)
  @MaxLength(160)
  name!: string;

  @IsString()
  @MaxLength(1000)
  description!: string;

  @IsString()
  @MaxLength(8000)
  instructions!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(1000)
  fallbackMessage!: string;
}

@Controller("workspaces/:slug/agent")
export class AgentsController {
  constructor(private readonly agents: AgentsService) {}

  @Get()
  async get(
    @Param("slug") slug: string,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    const { membership } = requireWorkspace(actor, slug);
    return this.agents.getAgent(membership.institutionId);
  }

  @Put()
  async save(
    @Param("slug") slug: string,
    @Body() body: SaveAgentDto,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    const { user, membership } = requireInstitutionAdmin(actor, slug);
    return this.agents.saveAgent({
      actorId: user.userId,
      institutionId: membership.institutionId,
      institutionSlug: slug,
      expectedLockVersion: body.expectedLockVersion,
      name: body.name,
      description: body.description,
      instructions: body.instructions,
      fallbackMessage: body.fallbackMessage,
    });
  }
}
