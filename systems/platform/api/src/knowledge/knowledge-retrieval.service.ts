import { randomUUID } from "node:crypto";
import { Inject, Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource } from "typeorm";
import type { AppConfig } from "../config/configuration";
import { LIGHTRAG_CLIENT } from "../lightrag/lightrag.module";
import { LightRagClient, LightRagError } from "../lightrag/lightrag.client";
import { deriveKnowledgeGenerationWorkspaceKey } from "../lightrag/lightrag.keys";
import { citationSchema } from "../conversations/contracts";

export type KnowledgeCitation = {
  sourceId: string;
  referenceId?: string;
  title: string;
  location: Record<string, string | number | boolean | null>;
  links?: string[];
};

type LeaseRow = {
  lease_id: string;
  knowledge_space_id: string;
  generation_id: string;
  workspace_key: string;
};

type ManifestRow = {
  generation_id: string;
  source_id: string;
  revision_id: string;
  document_key: string;
  title: string;
  kind: string;
  source_url: string | null;
};

function cleanAnswer(text: string): string {
  return text
    .replace(/\n#{1,6}\s*References\s*\n[\s\S]*$/i, "")
    .replace(/\n\*\*References\*\*\s*\n[\s\S]*$/i, "")
    .trim();
}

export class KnowledgeRetrievalError extends Error {
  constructor(
    readonly code: "RETRIEVAL_EMPTY" | "SCOPE_VIOLATION" | "DEPENDENCY_UNAVAILABLE",
    readonly retryable: boolean,
  ) {
    super(code);
    this.name = "KnowledgeRetrievalError";
  }
}

@Injectable()
export class KnowledgeRetrievalService {
  private readonly logger = new Logger(KnowledgeRetrievalService.name);
  private readonly config: AppConfig;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(LIGHTRAG_CLIENT) private readonly client: LightRagClient,
    configService: ConfigService,
  ) {
    this.config = configService.getOrThrow<AppConfig>("app");
  }

  private workspaceSecret(): string {
    return this.config.LIGHTRAG_WORKSPACE_SECRET ?? this.config.LIGHTRAG_SIGNING_SECRET ?? "";
  }

  private assertConfigured(): void {
    if (!this.config.LIGHTRAG_ADAPTER_URL || !this.config.LIGHTRAG_SERVICE_TOKEN) {
      throw new KnowledgeRetrievalError("DEPENDENCY_UNAVAILABLE", true);
    }
    if (!this.config.LIGHTRAG_SIGNING_SECRET) {
      throw new KnowledgeRetrievalError("DEPENDENCY_UNAVAILABLE", true);
    }
  }

  private async acquireLeases(spaceIds: string[], correlationId: string): Promise<LeaseRow[]> {
    if (spaceIds.length === 0) return [];
    return this.dataSource.transaction(async (manager) => {
      for (const spaceId of spaceIds) {
        const generationId = randomUUID();
        await manager.query(
          `select * from public.ensure_knowledge_space_generation($1::uuid, $2::uuid, $3::text)`,
          [
            spaceId,
            generationId,
            deriveKnowledgeGenerationWorkspaceKey({
              secret: this.workspaceSecret(),
              knowledgeSpaceId: spaceId,
              generationId,
            }),
          ],
        );
      }
      return manager.query<LeaseRow[]>(
        `select lease_id, knowledge_space_id, generation_id, workspace_key
           from public.acquire_knowledge_read_leases($1::uuid[], $2::uuid, $3::int)`,
        [spaceIds, correlationId, this.config.LIGHTRAG_LEASE_TTL_SECONDS],
      );
    });
  }

  private async renew(leaseIds: string[]): Promise<void> {
    if (leaseIds.length === 0) return;
    await this.dataSource
      .query(`select public.renew_knowledge_read_leases($1::uuid[], $2::int)`, [
        leaseIds,
        this.config.LIGHTRAG_LEASE_TTL_SECONDS,
      ])
      .catch((error: unknown) => {
        this.logger.warn(
          `Knowledge read lease renewal failed: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      });
  }

  private async release(leaseIds: string[]): Promise<void> {
    if (leaseIds.length === 0) return;
    await this.dataSource
      .query(`select public.release_knowledge_read_leases($1::uuid[])`, [leaseIds])
      .catch(() => undefined);
  }

  private async manifests(generationIds: string[]): Promise<Map<string, ManifestRow[]>> {
    if (generationIds.length === 0) return new Map();
    const rows = await this.dataSource.query<ManifestRow[]>(
      `select d.generation_id, d.source_id, d.revision_id, d.document_key,
              s.title, s.kind::text as kind, s.source_url
         from public.knowledge_generation_documents d
         join public.knowledge_sources s
           on s.id = d.source_id and s.knowledge_space_id = d.knowledge_space_id
        where d.generation_id = any($1::uuid[])
        order by d.generation_id, d.source_id`,
      [generationIds],
    );
    const result = new Map<string, ManifestRow[]>();
    for (const row of rows) {
      const list = result.get(row.generation_id) ?? [];
      list.push(row);
      result.set(row.generation_id, list);
    }
    return result;
  }

  private citation(row: ManifestRow, referenceId: string): KnowledgeCitation {
    const location: Record<string, string | number | boolean | null> = {
      revisionId: row.revision_id,
      documentKey: row.document_key,
    };
    const links: string[] = [];
    if (row.source_url) {
      location.type = "url";
      location.url = row.source_url;
      if (/^https?:\/\//i.test(row.source_url)) links.push(row.source_url);
    }
    return citationSchema.parse({
      sourceId: row.source_id,
      referenceId,
      title: row.title.slice(0, 200),
      location,
      ...(links.length > 0 ? { links } : {}),
    });
  }

  /**
   * Queries one active generation at a time. The first workspace with evidence
   * produces the citizen answer; every reference must match that generation's
   * manifest before a token or citation is emitted.
   */
  async answer(input: {
    knowledgeSpaceIds: string[];
    query: string;
    correlationId: string;
    signal: AbortSignal;
    onToken(delta: string): void;
    onCitation(citation: KnowledgeCitation): void;
  }): Promise<{ text: string; citations: KnowledgeCitation[] }> {
    this.assertConfigured();
    const spaces = [...new Set(input.knowledgeSpaceIds)];
    const leases = await this.acquireLeases(spaces, input.correlationId);
    if (leases.length === 0) {
      throw new KnowledgeRetrievalError("RETRIEVAL_EMPTY", false);
    }
    const leaseIds = leases.map((lease) => lease.lease_id);
    const renewTimer = setInterval(() => {
      void this.renew(leaseIds);
    }, this.config.LIGHTRAG_READ_LEASE_RENEW_MS);
    renewTimer.unref();

    try {
      const manifestByGeneration = await this.manifests(leases.map((lease) => lease.generation_id));
      let dependencyFailure: LightRagError | null = null;

      for (const lease of leases) {
        const manifest = manifestByGeneration.get(lease.generation_id) ?? [];
        const byDocumentKey = new Map(manifest.map((row) => [row.document_key, row]));
        let references: Array<{ referenceId: string; documentKey: string }> | null = null;
        let text = "";
        const citations: KnowledgeCitation[] = [];
        let noEvidence = false;

        try {
          for await (const event of this.client.queryStream({
            workspaceKey: lease.workspace_key,
            query: input.query,
            responseInstructions: this.config.LIGHTRAG_RESPONSE_INSTRUCTIONS,
            correlationId: input.correlationId,
            signal: input.signal,
          })) {
            if (event.type === "references") {
              if (event.references.some((reference) => !byDocumentKey.has(reference.documentKey))) {
                throw new KnowledgeRetrievalError("SCOPE_VIOLATION", false);
              }
              references = event.references;
              if (references.length > 0) {
                const seen = new Set<string>();
                for (const reference of references) {
                  const row = byDocumentKey.get(reference.documentKey);
                  if (!row) continue;
                  const key = `${row.source_id}:${row.revision_id}`;
                  if (seen.has(key)) continue;
                  seen.add(key);
                  const citation = this.citation(row, reference.referenceId);
                  citations.push(citation);
                  input.onCitation(citation);
                }
              }
            } else if (event.type === "token") {
              if (references === null) {
                throw new KnowledgeRetrievalError("SCOPE_VIOLATION", false);
              }
              text += event.delta;
              input.onToken(event.delta);
            } else if (event.type === "done") {
              noEvidence = event.finishReason === "no_evidence";
              break;
            } else {
              dependencyFailure =
                dependencyFailure ?? new LightRagError(event.code, event.retryable, 502);
              break;
            }
          }
        } catch (error) {
          if (error instanceof KnowledgeRetrievalError) throw error;
          if (error instanceof LightRagError) {
            dependencyFailure = dependencyFailure ?? error;
            continue;
          }
          throw error;
        }

        if (references && references.length > 0) {
          if (text.trim().length === 0) {
            throw new KnowledgeRetrievalError("RETRIEVAL_EMPTY", false);
          }
          return { text: cleanAnswer(text), citations };
        }
        if (!noEvidence && citations.length > 0) {
          return { text: cleanAnswer(text), citations };
        }
      }

      if (dependencyFailure) {
        throw new KnowledgeRetrievalError("DEPENDENCY_UNAVAILABLE", true);
      }
      throw new KnowledgeRetrievalError("RETRIEVAL_EMPTY", false);
    } finally {
      clearInterval(renewTimer);
      await this.release(leaseIds);
    }
  }
}
