import { Injectable } from "@nestjs/common";
import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource } from "typeorm";
import { AppError } from "../common/errors";
import { StorageService } from "../storage/storage.service";

export type KnowledgeScope = {
  actorId: string;
  portal: "workspace" | "platform";
  institutionId: string | null;
  institutionSlug: string | null;
};

@Injectable()
export class KnowledgeService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly storage: StorageService,
  ) {}

  private async spaceId(scope: KnowledgeScope): Promise<string> {
    const rows =
      scope.portal === "workspace"
        ? await this.dataSource.query<Array<{ id: string }>>(
            `select id from public.knowledge_spaces
              where owner_scope = 'institution' and institution_id = $1`,
            [scope.institutionId],
          )
        : await this.dataSource.query<Array<{ id: string }>>(
            `select id from public.knowledge_spaces
              where owner_scope = 'platform' limit 1`,
          );
    if (!rows[0]) throw new AppError(404, "KNOWLEDGE_SPACE_NOT_FOUND");
    return rows[0].id;
  }

  async listSources(scope: KnowledgeScope) {
    const spaceId = await this.spaceId(scope);
    return this.dataSource.query(
      `select id, kind::text as kind, title, source_url, mime_type, byte_size,
              status::text as status, is_active, serving_state::text as serving_state,
              edit_version, created_at, updated_at
         from public.knowledge_sources
        where knowledge_space_id = $1
        order by updated_at desc
        limit 200`,
      [spaceId],
    );
  }

  async original(scope: KnowledgeScope, sourceId: string) {
    const spaceId = await this.spaceId(scope);
    const rows = await this.dataSource.query<
      Array<{
        id: string;
        title: string;
        mime_type: string | null;
        storage_path: string | null;
      }>
    >(
      `select id, title, mime_type, storage_path
         from public.knowledge_sources
        where id = $1 and knowledge_space_id = $2 and is_active`,
      [sourceId, spaceId],
    );
    const source = rows[0];
    if (!source?.storage_path) throw new AppError(404, "KNOWLEDGE_SOURCE_NOT_FOUND");
    const bytes = await this.storage.getObjectBytes(
      this.storage.buckets.knowledge,
      source.storage_path,
    );
    return {
      bytes,
      mimeType: source.mime_type ?? "application/octet-stream",
      filename: `${source.title.replace(/["\\\r\n]/g, "_")}`,
    };
  }

  async publish(input: {
    scope: KnowledgeScope;
    sourceId: string;
    idempotencyKey: string;
  }) {
    return this.changePublication("publish", input);
  }

  async unpublish(input: {
    scope: KnowledgeScope;
    sourceId: string;
    idempotencyKey: string;
  }) {
    return this.changePublication("unpublish", input);
  }

  private async changePublication(
    action: "publish" | "unpublish",
    input: {
      scope: KnowledgeScope;
      sourceId: string;
      idempotencyKey: string;
    },
  ) {
    const { scope } = input;
    const rows = await this.dataSource.query<Array<{ id: string }>>(
      `select id from public.knowledge_sources
        where id = $1 and knowledge_space_id = (
          select id from public.knowledge_spaces
           where ($2 = 'platform' and owner_scope = 'platform')
              or ($2 = 'workspace' and owner_scope = 'institution' and institution_id = $3)
        )`,
      [input.sourceId, scope.portal, scope.institutionId],
    );
    if (!rows[0]) throw new AppError(404, "KNOWLEDGE_SOURCE_NOT_FOUND");
    const [source] = await this.dataSource.query<Array<{ edit_version: number }>>(
      `select edit_version from public.knowledge_sources where id = $1`,
      [input.sourceId],
    );
    const fn =
      action === "publish"
        ? "public.request_knowledge_publication"
        : "public.request_knowledge_unpublication";
    try {
      const result = await this.dataSource.query(
        `select ${fn}($1::uuid, $2::text, $3::uuid, $4::text, $5::uuid, $6, $7::uuid) as result`,
        [
          scope.actorId,
          scope.portal,
          scope.institutionId,
          scope.institutionSlug,
          input.sourceId,
          source.edit_version,
          input.idempotencyKey,
        ],
      );
      return result[0]?.result ?? { ok: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      if (message.includes("IDEMPOTENCY_CONFLICT")) {
        throw new AppError(409, "KNOWLEDGE_PUBLICATION_IDEMPOTENCY_CONFLICT");
      }
      if (message.includes("ALREADY_SERVING")) {
        throw new AppError(409, "KNOWLEDGE_PUBLICATION_ALREADY_SERVING");
      }
      if (message.includes("IN_PROGRESS")) {
        throw new AppError(409, "KNOWLEDGE_PUBLICATION_IN_PROGRESS");
      }
      if (message.includes("NOT_FOUND")) {
        throw new AppError(404, "KNOWLEDGE_SOURCE_NOT_FOUND");
      }
      throw error;
    }
  }
}
