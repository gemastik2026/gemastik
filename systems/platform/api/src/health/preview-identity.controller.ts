import { Controller, Get, Req, Res } from "@nestjs/common";
import type { Request, Response } from "express";
import { Public } from "../auth/decorators";

@Controller("preview")
export class PreviewIdentityController {
  @Public()
  @Get("identity")
  identity(@Req() request: Request, @Res({ passthrough: true }) response: Response) {
    if (process.env["PREVIEW_MODE"] !== "true") {
      response.status(404);
      return { status: "not_found" };
    }
    const toInt = (value: string | undefined): number | null => {
      if (value === undefined || !/^[1-9][0-9]*$/.test(value)) return null;
      const parsed = Number.parseInt(value, 10);
      return Number.isSafeInteger(parsed) ? parsed : null;
    };
    const forwardedHost = request.headers["x-forwarded-host"];
    const hostname =
      typeof forwardedHost === "string" ? (forwardedHost.split(":")[0] ?? null) : null;
    response.setHeader("cache-control", "no-store");
    return {
      sessionId: toInt(process.env["PREVIEW_SESSION_ID"]),
      generation: toInt(process.env["PREVIEW_GENERATION"]),
      repositoryId: toInt(process.env["PREVIEW_REPOSITORY_ID"]),
      prNumber: toInt(process.env["PREVIEW_PR_NUMBER"]),
      hostname,
      candidateSha: process.env["RELEASE_SHA"] ?? null,
    };
  }
}
