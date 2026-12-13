import { Inject, Injectable } from "@nestjs/common";
import { DataSource } from "typeorm";

export type KnowledgeSpaceDescriptor = {
  id: string;
  alias: string;
  ownerScope: "platform" | "institution";
  institutionId: string | null;
  name: string;
  institution: string;
  topic: string;
  titles?: string[];
};

type SpaceRow = {
  id: string;
  owner_scope: "platform" | "institution";
  institution_id: string | null;
  display_name: string | null;
  topic: string | null;
  institution_name: string | null;
  institution_slug: string | null;
  titles: string[] | null;
};

function slugify(value: string, fallback: string): string {
  const slug = value
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return /^[a-z0-9][a-z0-9-]*$/.test(slug) ? slug : fallback;
}

/**
 * Two separate decisions:
 *  1. May this conversation read the space at all? Answered by the auditable
 *     access policy in PostgreSQL.
 *  2. Is this space relevant to the citizen's need? Answered by the retrieval
 *     planner using public descriptors only.
 *
 * Source relevance never expands access.
 */
@Injectable()
export class KnowledgeAccessService {
  constructor(@Inject(DataSource) private readonly dataSource: DataSource) {}

  async authorizedSpaces(institutionId: string | null): Promise<KnowledgeSpaceDescriptor[]> {
    const rows = await this.dataSource.query<SpaceRow[]>(
      `select space.id, space.owner_scope, space.institution_id,
              space.display_name, space.topic,
              coalesce(i.name, 'Platform') as institution_name,
              i.slug as institution_slug,
              coalesce(
                array_agg(distinct source.title order by source.title)
                  filter (where source.id is not null),
                '{}'::text[]
              ) as titles
         from public.knowledge_authorized_spaces($1::uuid) space
         left join public.institutions i on i.id = space.institution_id
         left join public.knowledge_space_generation_pointers pointer
           on pointer.knowledge_space_id = space.id
         left join public.knowledge_generation_documents document
           on document.generation_id = pointer.generation_id
         left join public.knowledge_sources source
           on source.id = document.source_id
          and source.knowledge_space_id = document.knowledge_space_id
        group by space.id, space.owner_scope, space.institution_id, space.display_name,
                 space.topic, i.name, i.slug
        order by (space.owner_scope = 'platform') desc, i.name nulls first, space.id`,
      [institutionId],
    );

    const usedAliases = new Set<string>();
    return rows.map((row) => {
      const base = slugify(
        row.owner_scope === "platform"
          ? "platform"
          : (row.institution_slug ?? row.institution_name ?? ""),
        `space-${row.id.slice(0, 8)}`,
      );
      let alias = base;
      let suffix = 2;
      while (usedAliases.has(alias)) {
        const tail = `-${String(suffix)}`;
        alias = `${base.slice(0, 40 - tail.length)}${tail}`;
        suffix += 1;
      }
      usedAliases.add(alias);
      const titles = (row.titles ?? []).filter((title) => title.trim().length > 0);
      const topic =
        row.topic?.trim() ||
        (titles.length > 0 ? `Sumber terbit: ${titles.join("; ")}` : "Belum ada sumber terbit.");
      return {
        id: row.id,
        alias,
        ownerScope: row.owner_scope,
        institutionId: row.institution_id,
        name: row.display_name?.trim() || row.institution_name || "Platform",
        institution: row.institution_name ?? "Platform",
        topic: topic.slice(0, 500),
        titles,
      };
    });
  }

  /** Re-check authorization when a new target is added mid-request. */
  async authorize(spaceIds: string[], institutionId: string | null): Promise<Set<string>> {
    const authorized = await this.authorizedSpaces(institutionId);
    const allowed = new Set(authorized.map((space) => space.id));
    return new Set(spaceIds.filter((spaceId) => allowed.has(spaceId)));
  }
}
