import { Controller, Get, Query, Req, Res } from "@nestjs/common";
import type { Request, Response } from "express";
import type { RequestActor } from "../common/actor";
import { CurrentActor } from "../common/current-actor.decorator";
import { requireUser } from "../common/access";
import { AppError } from "../common/errors";
import { StorageService, type StoredObject } from "../storage/storage.service";

@Controller("institution-logos")
export class InstitutionLogosController {
  constructor(private readonly storage: StorageService) {}

  @Get()
  async download(
    @Query("path") rawPath: string | undefined,
    @CurrentActor() actor: RequestActor | undefined,
    @Req() _request: Request,
    @Res() response: Response,
  ) {
    requireUser(actor);
    const path = (rawPath ?? "").trim();
    if (!path || path.startsWith("/") || path.includes("..") || path.includes("\\")) {
      throw new AppError(404, "LOGO_NOT_FOUND");
    }
    let object: StoredObject;
    try {
      object = await this.storage.getObject(this.storage.buckets.logos, path);
    } catch {
      throw new AppError(404, "LOGO_NOT_FOUND");
    }
    response.setHeader("Cache-Control", "private, max-age=300");
    if (object.contentType) response.setHeader("Content-Type", object.contentType);
    if (object.contentLength) response.setHeader("Content-Length", object.contentLength);
    object.body.pipe(response);
  }
}
