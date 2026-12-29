import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Put,
  Query,
  Req,
  Res,
  StreamableFile,
} from "@nestjs/common";
import type { Request, Response } from "express";
import type { RequestActor } from "../common/actor";
import { CurrentActor } from "../common/current-actor.decorator";
import { requireInstitutionAdmin, requirePlatformAdmin } from "../common/access";
import { idempotencyKey } from "../common/idempotency";
import { ScrapingService, type ScrapeCollectionQuery, type ScrapeScope } from "./scraping.service";
import { isNumberedPageQuery, parsePageParam, parsePageWindow } from "../common/pagination";

@Controller("workspaces/:slug/scrape-jobs")
export class WorkspaceScrapingController {
  constructor(private readonly scraping: ScrapingService) {}

  private scope(actor: RequestActor | undefined, slug: string): ScrapeScope {
    const { user, membership } = requireInstitutionAdmin(actor, slug);
    return {
      actorId: user.userId,
      portal: "workspace",
      institutionId: membership.institutionId,
      institutionSlug: slug,
    };
  }

  @Get()
  async list(
    @Param("slug") slug: string,
    @CurrentActor() actor: RequestActor | undefined,
    @Query("operation") operation?: string,
    @Query("state") state?: string,
    @Query("search") search?: string,
    @Query("limit") limit?: string,
  ) {
    return this.scraping.list(this.scope(actor, slug), {
      operation,
      state,
      search,
      limit: limit ? Number(limit) : undefined,
    });
  }

  @Post()
  @HttpCode(201)
  async create(
    @Param("slug") slug: string,
    @Body() body: unknown,
    @CurrentActor() actor: RequestActor | undefined,
    @Req() request: Request,
  ) {
    return this.scraping.create(this.scope(actor, slug), body, idempotencyKey(request));
  }

  @Get("collection")
  async collection(
    @Param("slug") slug: string,
    @Query() query: ScrapeCollectionQuery,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    return this.scraping.collection(this.scope(actor, slug), query);
  }

  @Get("status-counts")
  async statusCounts(
    @Param("slug") slug: string,
    @Query() query: ScrapeCollectionQuery,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    return {
      counts: await this.scraping.stateCounts(this.scope(actor, slug), query),
    };
  }

  @Get(":jobId/artifacts/:resultId/:artifact")
  async artifact(
    @Param("slug") slug: string,
    @Param("jobId") jobId: string,
    @Param("resultId") resultId: string,
    @Param("artifact") artifact: string,
    @CurrentActor() actor: RequestActor | undefined,
    @Res({ passthrough: true }) response: Response,
  ) {
    const result = await this.scraping.artifact({
      scope: this.scope(actor, slug),
      jobId,
      resultId,
      artifact,
    });
    response.setHeader("Cache-Control", "private, no-store");
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
    return new StreamableFile(
      typeof result.body === "string" ? Buffer.from(result.body, "utf8") : result.body,
      { type: result.contentType },
    );
  }

  @Get(":jobId")
  async get(
    @Param("slug") slug: string,
    @Param("jobId") jobId: string,
    @Query() query: ScrapeCollectionQuery,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    const numbered =
      isNumberedPageQuery(query) ||
      query.resultsPage !== undefined ||
      query.discoveriesPage !== undefined ||
      query.attemptsPage !== undefined;
    const window = parsePageWindow(query);
    return this.scraping.get(
      this.scope(actor, slug),
      jobId,
      numbered
        ? {
            resultsPage: window.page,
            discoveriesPage: parsePageParam(query.discoveriesPage),
            attemptsPage: parsePageParam(query.attemptsPage),
            pageSize: window.pageSize,
          }
        : undefined,
    );
  }

  @Delete(":jobId")
  async remove(
    @Param("slug") slug: string,
    @Param("jobId") jobId: string,
    @CurrentActor() actor: RequestActor | undefined,
    @Req() request: Request,
  ) {
    return this.scraping.remove(this.scope(actor, slug), jobId, idempotencyKey(request));
  }

  @Post(":jobId/cancel")
  @HttpCode(200)
  async cancel(
    @Param("slug") slug: string,
    @Param("jobId") jobId: string,
    @CurrentActor() actor: RequestActor | undefined,
    @Req() request: Request,
  ) {
    return this.scraping.cancel(this.scope(actor, slug), jobId, idempotencyKey(request));
  }

  @Post(":jobId/retry")
  @HttpCode(200)
  async retry(
    @Param("slug") slug: string,
    @Param("jobId") jobId: string,
    @CurrentActor() actor: RequestActor | undefined,
    @Req() request: Request,
  ) {
    return this.scraping.retry(this.scope(actor, slug), jobId, idempotencyKey(request));
  }

  @Post(":jobId/fail")
  @HttpCode(200)
  async fail(
    @Param("slug") slug: string,
    @Param("jobId") jobId: string,
    @CurrentActor() actor: RequestActor | undefined,
    @Req() request: Request,
  ) {
    return this.scraping.fail(this.scope(actor, slug), jobId, idempotencyKey(request));
  }

  @Post(":jobId/review")
  @HttpCode(200)
  async review(
    @Param("slug") slug: string,
    @Param("jobId") jobId: string,
    @Body() body: unknown,
    @CurrentActor() actor: RequestActor | undefined,
    @Req() request: Request,
  ) {
    return this.scraping.review(this.scope(actor, slug), jobId, body, idempotencyKey(request));
  }

  @Put(":jobId/results/:resultId/markdown-draft")
  @HttpCode(200)
  async markdownDraft(
    @Param("slug") slug: string,
    @Param("jobId") jobId: string,
    @Param("resultId") resultId: string,
    @Body() body: unknown,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    return this.scraping.saveMarkdownDraft(this.scope(actor, slug), jobId, resultId, body);
  }

  @Post(":jobId/selections")
  @HttpCode(200)
  async selections(
    @Param("slug") slug: string,
    @Param("jobId") jobId: string,
    @Body() body: unknown,
    @CurrentActor() actor: RequestActor | undefined,
    @Req() request: Request,
  ) {
    return this.scraping.selections(this.scope(actor, slug), jobId, body, idempotencyKey(request));
  }
}

@Controller("platform/scrape-jobs")
export class PlatformScrapingController {
  constructor(private readonly scraping: ScrapingService) {}

  private scope(actor: RequestActor | undefined): ScrapeScope {
    const user = requirePlatformAdmin(actor);
    return {
      actorId: user.userId,
      portal: "platform",
      institutionId: null,
      institutionSlug: null,
    };
  }

  @Get()
  async list(
    @CurrentActor() actor: RequestActor | undefined,
    @Query("operation") operation?: string,
    @Query("state") state?: string,
    @Query("search") search?: string,
    @Query("limit") limit?: string,
  ) {
    return this.scraping.list(this.scope(actor), {
      operation,
      state,
      search,
      limit: limit ? Number(limit) : undefined,
    });
  }

  @Post()
  @HttpCode(201)
  async create(
    @Body() body: unknown,
    @CurrentActor() actor: RequestActor | undefined,
    @Req() request: Request,
  ) {
    return this.scraping.create(this.scope(actor), body, idempotencyKey(request));
  }

  @Get("collection")
  async collection(
    @Query() query: ScrapeCollectionQuery,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    return this.scraping.collection(this.scope(actor), query);
  }

  @Get("status-counts")
  async statusCounts(
    @Query() query: ScrapeCollectionQuery,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    return {
      counts: await this.scraping.stateCounts(this.scope(actor), query),
    };
  }

  @Get(":jobId/artifacts/:resultId/:artifact")
  async artifact(
    @Param("jobId") jobId: string,
    @Param("resultId") resultId: string,
    @Param("artifact") artifact: string,
    @CurrentActor() actor: RequestActor | undefined,
    @Res({ passthrough: true }) response: Response,
  ) {
    const result = await this.scraping.artifact({
      scope: this.scope(actor),
      jobId,
      resultId,
      artifact,
    });
    response.setHeader("Cache-Control", "private, no-store");
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
    return new StreamableFile(
      typeof result.body === "string" ? Buffer.from(result.body, "utf8") : result.body,
      { type: result.contentType },
    );
  }

  @Get(":jobId")
  async get(
    @Param("jobId") jobId: string,
    @Query() query: ScrapeCollectionQuery,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    const numbered =
      isNumberedPageQuery(query) ||
      query.resultsPage !== undefined ||
      query.discoveriesPage !== undefined ||
      query.attemptsPage !== undefined;
    const window = parsePageWindow(query);
    return this.scraping.get(
      this.scope(actor),
      jobId,
      numbered
        ? {
            resultsPage: window.page,
            discoveriesPage: parsePageParam(query.discoveriesPage),
            attemptsPage: parsePageParam(query.attemptsPage),
            pageSize: window.pageSize,
          }
        : undefined,
    );
  }

  @Delete(":jobId")
  async remove(
    @Param("jobId") jobId: string,
    @CurrentActor() actor: RequestActor | undefined,
    @Req() request: Request,
  ) {
    return this.scraping.remove(this.scope(actor), jobId, idempotencyKey(request));
  }

  @Post(":jobId/cancel")
  @HttpCode(200)
  async cancel(
    @Param("jobId") jobId: string,
    @CurrentActor() actor: RequestActor | undefined,
    @Req() request: Request,
  ) {
    return this.scraping.cancel(this.scope(actor), jobId, idempotencyKey(request));
  }

  @Post(":jobId/retry")
  @HttpCode(200)
  async retry(
    @Param("jobId") jobId: string,
    @CurrentActor() actor: RequestActor | undefined,
    @Req() request: Request,
  ) {
    return this.scraping.retry(this.scope(actor), jobId, idempotencyKey(request));
  }

  @Post(":jobId/fail")
  @HttpCode(200)
  async fail(
    @Param("jobId") jobId: string,
    @CurrentActor() actor: RequestActor | undefined,
    @Req() request: Request,
  ) {
    return this.scraping.fail(this.scope(actor), jobId, idempotencyKey(request));
  }

  @Post(":jobId/review")
  @HttpCode(200)
  async review(
    @Param("jobId") jobId: string,
    @Body() body: unknown,
    @CurrentActor() actor: RequestActor | undefined,
    @Req() request: Request,
  ) {
    return this.scraping.review(this.scope(actor), jobId, body, idempotencyKey(request));
  }

  @Put(":jobId/results/:resultId/markdown-draft")
  @HttpCode(200)
  async markdownDraft(
    @Param("jobId") jobId: string,
    @Param("resultId") resultId: string,
    @Body() body: unknown,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    return this.scraping.saveMarkdownDraft(this.scope(actor), jobId, resultId, body);
  }

  @Post(":jobId/selections")
  @HttpCode(200)
  async selections(
    @Param("jobId") jobId: string,
    @Body() body: unknown,
    @CurrentActor() actor: RequestActor | undefined,
    @Req() request: Request,
  ) {
    return this.scraping.selections(this.scope(actor), jobId, body, idempotencyKey(request));
  }
}
