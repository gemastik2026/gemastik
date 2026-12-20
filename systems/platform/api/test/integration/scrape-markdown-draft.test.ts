import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { DataSource, QueryRunner } from "typeorm";
import { createDataSource } from "../../src/database/data-source";
import { maybeValue } from "../helpers/runtime";

const url = process.env["DATABASE_URL_TEST"];
const ORIGINAL_CHECKSUM = "a".repeat(64);
const DRAFT_CHECKSUM = "d".repeat(64);

describe.skipIf(!url)("scrape Markdown draft migration", () => {
  let dataSource: DataSource;

  beforeAll(async () => {
    dataSource = createDataSource({ url: url ?? "" });
    await dataSource.initialize();
  });

  afterAll(async () => {
    const source = maybeValue(dataSource);
    await source?.destroy();
  });

  async function withRollback(run: (queryRunner: QueryRunner) => Promise<void>): Promise<void> {
    const queryRunner = dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();
    try {
      await run(queryRunner);
    } finally {
      await queryRunner.rollbackTransaction();
      await queryRunner.release();
    }
  }

  it("saves a draft artifact and promotes that artifact into the Knowledge revision", async () => {
    await withRollback(async (queryRunner) => {
      const actorId = randomUUID();
      let spaceId: string = randomUUID();
      const jobId = randomUUID();
      const runId = randomUUID();
      const itemId = randomUUID();
      const resultId = randomUUID();
      const sourceUrl = `https://example.test/${jobId}`;
      const originalKey = `platform/${jobId}/${resultId}/markdown.md`;
      const draftKey = `platform/${jobId}/${resultId}/draft-${DRAFT_CHECKSUM}.md`;

      await queryRunner.query(`insert into auth.users (id, email) values ($1, $2)`, [
        actorId,
        `draft-${actorId}@example.test`,
      ]);
      await queryRunner.query(
        `insert into public.profiles (id, email, display_name, global_role)
         values ($1, $2, 'Draft Admin', 'platform_admin')`,
        [actorId, `draft-${actorId}@example.test`],
      );
      const existingPlatformSpace = await queryRunner.manager.query<Array<{ id: string }>>(
        `select id from public.knowledge_spaces where owner_scope = 'platform' limit 1`,
      );
      if (existingPlatformSpace[0]) {
        spaceId = existingPlatformSpace[0].id;
      } else {
        await queryRunner.query(
          `insert into public.knowledge_spaces (id, owner_scope, institution_id)
           values ($1, 'platform', null)`,
          [spaceId],
        );
      }
      await queryRunner.query(
        `insert into public.web_scrape_jobs (
           id, created_by, operation, source_url, state, request_options, counts,
           knowledge_space_id
         ) values ($1, $2, 'scrape', $3, 'needs_review', '{}',
           '{"discovered":0,"acquired":1,"failed":0,"needsReview":1,"indexing":0,"indexed":0,"rejected":0}',
           $4)`,
        [jobId, actorId, sourceUrl, spaceId],
      );
      await queryRunner.query(
        `insert into public.web_scrape_runs (
           id, operation, trigger, state, job_id, knowledge_space_id
         ) values ($1, 'scrape', 'manual', 'completed', $2, $3)`,
        [runId, jobId, spaceId],
      );
      await queryRunner.query(
        `insert into public.web_scrape_items (id, canonical_url, knowledge_space_id)
         values ($1, $2, $3)`,
        [itemId, sourceUrl, spaceId],
      );
      await queryRunner.query(
        `insert into public.web_scrape_item_revisions (
           id, item_id, run_id, attempt_id, canonical_url, final_url, media_type,
           byte_size, raw_checksum, normalized_checksum, original_storage_key,
           candidate_workspace_key, candidate_document_key, job_id, result_kind,
           state, title, description, available_artifacts, knowledge_space_id
         ) values (
           $1, $2, $3, $3, $4, $4, 'text/markdown', 5, $5, $5, $6, $7, $8,
           $9, 'content', 'needs_review', 'Judul asli', 'Deskripsi asli',
           array['markdown'], $10
         )`,
        [
          resultId,
          itemId,
          runId,
          sourceUrl,
          ORIGINAL_CHECKSUM,
          originalKey,
          "b".repeat(64),
          "c".repeat(64),
          jobId,
          spaceId,
        ],
      );
      await queryRunner.query(
        `insert into public.web_scrape_result_artifacts (
           result_id, knowledge_space_id, format, storage_key, media_type, checksum, byte_size
         ) values ($1, $2, 'markdown', $3, 'text/markdown', $4, 5)`,
        [resultId, spaceId, originalKey, ORIGINAL_CHECKSUM],
      );

      const saved = await queryRunner.manager.query<Array<{ checksum: string }>>(
        `select public.save_web_scrape_markdown_draft(
           $1, 'platform', null, null, $2, $3, $4, $5, 5, $6
         ) as checksum`,
        [actorId, jobId, resultId, draftKey, DRAFT_CHECKSUM, ORIGINAL_CHECKSUM],
      );
      expect(saved[0]?.checksum).toBe(DRAFT_CHECKSUM);

      const revision = await queryRunner.manager.query<
        Array<{
          title: string;
          description: string;
          canonical_url: string;
          normalized_checksum: string;
        }>
      >(
        `select title, description, canonical_url, normalized_checksum
           from public.web_scrape_item_revisions where id = $1`,
        [resultId],
      );
      expect(revision[0]).toMatchObject({
        title: "Judul asli",
        description: "Deskripsi asli",
        canonical_url: sourceUrl,
        normalized_checksum: DRAFT_CHECKSUM,
      });

      await queryRunner.query("savepoint stale_draft");
      await expect(
        queryRunner.query(
          `select public.save_web_scrape_markdown_draft(
             $1, 'platform', null, null, $2, $3, $4, $5, 5, $6
           )`,
          [
            actorId,
            jobId,
            resultId,
            `platform/${jobId}/${resultId}/draft-stale.md`,
            "e".repeat(64),
            ORIGINAL_CHECKSUM,
          ],
        ),
      ).rejects.toThrow(/WEB_SCRAPE_MARKDOWN_DRAFT_CONFLICT/);
      await queryRunner.query("rollback to savepoint stale_draft");

      await queryRunner.query(
        `update public.web_scrape_item_revisions
            set state = 'indexing', index_lease_owner = 'draft-test-worker',
                index_lease_expires_at = now() + interval '1 hour'
          where id = $1`,
        [resultId],
      );
      await queryRunner.query(
        `select public.complete_web_scrape_result_index(
           $1, 'draft-test-worker', $2, $3, $4, $5
         )`,
        [resultId, "e".repeat(64), "f".repeat(64), DRAFT_CHECKSUM, "e".repeat(64)],
      );

      const knowledgeRevision = await queryRunner.manager.query<
        Array<{ content_storage_path: string; content_checksum: string }>
      >(
        `select content_storage_path, content_checksum
           from public.knowledge_source_revisions
          where knowledge_space_id = $1
          order by created_at desc, id desc
          limit 1`,
        [spaceId],
      );
      expect(knowledgeRevision[0]).toMatchObject({
        content_storage_path: draftKey,
        content_checksum: DRAFT_CHECKSUM,
      });

      const indexedDocument = await queryRunner.manager.query<
        Array<{ artifact_storage_key: string; artifact_checksum: string }>
      >(
        `select artifact_storage_key, artifact_checksum
           from public.knowledge_indexed_documents
          where knowledge_space_id = $1
          order by created_at desc, id desc
          limit 1`,
        [spaceId],
      );
      expect(indexedDocument[0]).toMatchObject({
        artifact_storage_key: draftKey,
        artifact_checksum: DRAFT_CHECKSUM,
      });
    });
  });
});
