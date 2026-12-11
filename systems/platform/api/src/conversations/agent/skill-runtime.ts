import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource } from "typeorm";
import { Injectable } from "@nestjs/common";
import { StorageService } from "../../storage/storage.service";
import type { SkillActivationState } from "../contracts";

export type SkillResource = {
  path: string;
  mimeType: string;
  byteSize: number;
  storageKey: string;
  isText: boolean;
};

export type SkillCatalogEntry = {
  skillId: string;
  revisionId: string;
  name: string;
  description: string;
  instructions: string;
  resources: SkillResource[];
};

type SkillRow = {
  id: string;
  package_revision_id: string;
  name: string;
  description: string;
  instructions: string;
};

type FileRow = {
  revision_id: string;
  path: string;
  storage_key: string;
  mime_type: string;
  byte_size: string | number;
  is_text: boolean;
};

@Injectable()
export class SkillRuntimeLoader {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly storage: StorageService,
  ) {}

  async loadCatalog(input: {
    agentId: string;
    institutionId: string | null;
  }): Promise<SkillCatalogEntry[]> {
    const skills = await this.dataSource.query<SkillRow[]>(
      `select id, package_revision_id, name, description, instructions
         from public.skills
        where agent_id = $1
          and archived_at is null
          and publication_status = 'published'
          and (owner_scope = 'platform' or institution_id = $2)
        order by sort_order, name`,
      [input.agentId, input.institutionId],
    );
    if (skills.length === 0) return [];
    const files = await this.dataSource.query<FileRow[]>(
      `select revision_id, path, storage_key, mime_type, byte_size, is_text
         from public.skill_package_files
        where revision_id = any($1::uuid[])
        order by path`,
      [skills.map((skill) => skill.package_revision_id)],
    );
    const filesByRevision = new Map<string, SkillResource[]>();
    for (const file of files) {
      const list = filesByRevision.get(file.revision_id) ?? [];
      list.push({
        path: file.path,
        mimeType: file.mime_type,
        byteSize: Number(file.byte_size),
        storageKey: file.storage_key,
        isText: file.is_text,
      });
      filesByRevision.set(file.revision_id, list);
    }
    return skills.map((skill) => ({
      skillId: skill.id,
      revisionId: skill.package_revision_id,
      name: skill.name,
      description: skill.description,
      instructions: skill.instructions,
      resources: filesByRevision.get(skill.package_revision_id) ?? [],
    }));
  }

  isActive(
    catalog: SkillCatalogEntry[],
    state: SkillActivationState,
    skillId: string,
    revisionId: string,
  ): boolean {
    if (!catalog.some((entry) => entry.skillId === skillId && entry.revisionId === revisionId)) {
      return false;
    }
    return state.activations.some(
      (activation) => activation.skillId === skillId && activation.revisionId === revisionId,
    );
  }

  async readResource(input: {
    entry: SkillCatalogEntry;
    path: string;
    offset: number;
    limit: number;
  }): Promise<
    | { kind: "text"; path: string; mimeType: string; content: string; nextOffset: number | null }
    | { kind: "image"; path: string; mimeType: string; dataUrl: string }
  > {
    const resource = input.entry.resources.find((candidate) => candidate.path === input.path);
    if (!resource) throw new Error("SKILL_RESOURCE_NOT_FOUND");
    const bytes = await this.storage.getObjectBytes(
      this.storage.buckets.skills,
      resource.storageKey,
    );
    if (!resource.isText) {
      if (bytes.byteLength > 5 * 1024 * 1024) throw new Error("SKILL_RESOURCE_TOO_LARGE");
      return {
        kind: "image",
        path: resource.path,
        mimeType: resource.mimeType,
        dataUrl: `data:${resource.mimeType};base64,${bytes.toString("base64")}`,
      };
    }
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const offset = Math.min(input.offset, text.length);
    const limit = Math.min(Math.max(input.limit, 1), 32_768);
    const end = Math.min(offset + limit, text.length);
    return {
      kind: "text",
      path: resource.path,
      mimeType: resource.mimeType,
      content: text.slice(offset, end),
      nextOffset: end < text.length ? end : null,
    };
  }
}
