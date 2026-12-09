import { createHash, randomUUID } from "node:crypto";
import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource } from "typeorm";
import type { AppConfig } from "../config/configuration";
import { StorageService } from "../storage/storage.service";

type ClaimedRun = {
  id: string;
  job_id: string;
  knowledge_space_id: string;
  operation: "scrape" | "crawl" | "map";
  state: string;
  attempt: number;
  lease_owner: string | null;
};

type JobRow = {
  id: string;
  operation: string;
  source_url: string;
  request_options: Record<string, unknown> | null;
  knowledge_space_id: string;
};

type SpaceRow = {
  owner_scope: "platform" | "institution";
  institution_id: string | null;
};

type FirecrawlResult = {
  markdown?: string;
  metadata?: Record<string, unknown>;
};

function sha256(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

const SUPPORTED_OPERATIONS = new Set(["scrape"]);

@Injectable()
export class ScrapingWorkerService {
  private readonly logger = new Logger(ScrapingWorkerService.name);
  private readonly config: AppConfig;
  private readonly workerId: string;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly storage: StorageService,
    configService: ConfigService,
  ) {
    this.config = configService.getOrThrow<AppConfig>("app");
    this.workerId =
      this.config.WORKER_ID ?? `scraping-${process.pid}-${Date.now()}`;
  }

  async tick(): Promise<boolean> {
    const runs = await this.dataSource.query<ClaimedRun[]>(
      `select id, job_id, knowledge_space_id, operation::text as operation,
              state::text as state, attempt, lease_owner
         from public.claim_web_scrape_attempt($1, $2)`,
      [this.workerId, this.config.WORKER_LEASE_SECONDS],
    );
    const run = runs[0];
    if (!run) return false;

    try {
      if (!this.config.FIRECRAWL_BASE_URL) {
        await this.failRun(run, "FIRECRAWL_NOT_CONFIGURED", false);
        return true;
      }
      if (!SUPPORTED_OPERATIONS.has(run.operation)) {
        await this.failRun(run, "OPERATION_NOT_IMPLEMENTED", false);
        return true;
      }
      await this.scrape(run);
    } catch (error) {
      const code =
        error instanceof Error && /^[A-Z_]{3,100}$/.test(error.message)
          ? error.message
          : "SCRAPE_FAILED";
      this.logger.warn(`Scrape run ${run.id} failed: ${code}`);
      await this.failRun(run, code, true);
    }
    return true;
  }

  private async scrape(run: ClaimedRun): Promise<void> {
    const jobs = await this.dataSource.query<JobRow[]>(
      `select id, operation::text as operation, source_url, request_options,
              knowledge_space_id
         from public.web_scrape_jobs
        where id = $1 and knowledge_space_id = $2`,
      [run.job_id, run.knowledge_space_id],
    );
    const job = jobs[0];
    if (!job) throw new Error("WEB_SCRAPE_JOB_NOT_FOUND");

    const spaces = await this.dataSource.query<SpaceRow[]>(
      `select owner_scope::text as owner_scope, institution_id
         from public.knowledge_spaces where id = $1`,
      [run.knowledge_space_id],
    );
    const space = spaces[0];
    if (!space) throw new Error("KNOWLEDGE_SPACE_NOT_FOUND");
    const ownerPrefix =
      space.owner_scope === "platform"
        ? "platform"
        : (space.institution_id ?? "platform");

    const response = await fetch(
      `${this.config.FIRECRAWL_BASE_URL}/v2/scrape`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url: job.source_url, formats: ["markdown"] }),
      },
    );
    if (!response.ok) {
      throw new Error(
        response.status === 429 || response.status >= 500
          ? "FIRECRAWL_UNAVAILABLE"
          : "FIRECRAWL_REJECTED",
      );
    }
    const payload = (await response.json()) as { data?: FirecrawlResult };
    const document = payload.data;
    if (!document?.markdown) throw new Error("FIRECRAWL_CONTRACT");
    const markdownText = document.markdown;

    const resultId = randomUUID();
    const markdown = Buffer.from(markdownText, "utf8");
    const storageKey = `${ownerPrefix}/${run.job_id}/${resultId}/original.md`;
    await this.storage.putObject({
      bucket: this.storage.buckets.knowledge,
      key: storageKey,
      body: markdown,
      contentType: "text/markdown",
    });

    const canonicalUrl =
      (typeof document.metadata?.url === "string" &&
        document.metadata.url) ||
      job.source_url;
    const finalUrl =
      (typeof document.metadata?.sourceURL === "string" &&
        document.metadata.sourceURL) ||
      canonicalUrl;
    const title =
      typeof document.metadata?.title === "string"
        ? document.metadata.title
        : null;

    await this.dataSource.transaction(async (manager) => {
      const existingItems = await manager.query<Array<{ id: string }>>(
        `select id from public.web_scrape_items
          where knowledge_space_id = $1 and canonical_url = $2
          limit 1`,
        [run.knowledge_space_id, canonicalUrl],
      );
      let itemId = existingItems[0]?.id;
      if (itemId) {
        await manager.query(
          `update public.web_scrape_items
              set last_seen_at = now(), updated_at = now()
            where id = $1 and knowledge_space_id = $2`,
          [itemId, run.knowledge_space_id],
        );
      } else {
        const created = await manager.query<Array<{ id: string }>>(
          `insert into public.web_scrape_items (canonical_url, knowledge_space_id)
           values ($1, $2) returning id`,
          [canonicalUrl, run.knowledge_space_id],
        );
        itemId = created[0].id;
      }

      const checksum = sha256(markdown);
      await manager.query(
        `insert into public.web_scrape_item_revisions
           (id, item_id, run_id, attempt_id, job_id, knowledge_space_id,
            canonical_url, final_url, media_type, byte_size, raw_checksum,
            normalized_checksum, original_storage_key, candidate_workspace_key,
            candidate_document_key, pipeline_hash, firecrawl_metadata,
            result_kind, state, title, markdown_excerpt, available_artifacts)
         values ($1, $2, $3, $3, $4, $5, $6, $7, 'text/markdown', $8, $9,
                 $9, $10, $11, $12, $9, $13::jsonb, 'content', 'needs_review',
                 $14, $15, array['markdown'])`,
        [
          resultId,
          itemId,
          run.id,
          run.job_id,
          run.knowledge_space_id,
          canonicalUrl,
          finalUrl,
          markdown.byteLength,
          checksum,
          storageKey,
          sha256(`${run.knowledge_space_id}:${run.job_id}`),
          sha256(`${run.job_id}:${resultId}`),
          JSON.stringify(document.metadata ?? {}),
          title,
          markdownText.slice(0, 500),
        ],
      );

      await manager.query(
        `update public.web_scrape_item_revisions
            set state = 'needs_review'
          where id = $1 and knowledge_space_id = $2`,
        [resultId, run.knowledge_space_id],
      );

      await manager.query(
        `update public.web_scrape_jobs
            set state = 'needs_review',
                counts = jsonb_build_object(
                  'discovered', 0, 'acquired', 1, 'failed', 0,
                  'needsReview', 1, 'indexing', 0, 'indexed', 0, 'rejected', 0
                ),
                state_changed_at = now(), updated_at = now()
          where id = $1 and knowledge_space_id = $2`,
        [run.job_id, run.knowledge_space_id],
      );

      await manager.query(
        `update public.web_scrape_runs
            set state = 'completed', completed_at = now(),
                lease_owner = null, lease_expires_at = null,
                heartbeat_at = null, updated_at = now()
          where id = $1`,
        [run.id],
      );
    });
  }

  private async failRun(
    run: ClaimedRun,
    code: string,
    retryable: boolean,
  ): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      await manager.query(
        `update public.web_scrape_jobs
            set state = 'failed',
                last_error_code = $3,
                last_error_summary = $4,
                state_changed_at = now(), terminal_at = now(), updated_at = now()
          where id = $1 and knowledge_space_id = $2`,
        [
          run.job_id,
          run.knowledge_space_id,
          code,
          "Pemrosesan scraping tidak dapat diselesaikan.",
        ],
      );
      await manager.query(
        `update public.web_scrape_runs
            set state = 'completed', failure_code = $3,
                completed_at = now(), lease_owner = null,
                lease_expires_at = null, heartbeat_at = null, updated_at = now()
          where id = $1 and knowledge_space_id = $2`,
        [run.id, run.knowledge_space_id, code],
      );
    });
    this.logger.warn(
      `Scrape run ${run.id} marked failed (${code}, retryable=${retryable})`,
    );
  }
}
