import "server-only";

import type { LiveGovAgent } from "./live-agent";
import { skillActivationStateSchema, type SkillActivationState } from "./contracts";

export { skillActivationStateSchema } from "./contracts";
export type { SkillActivationState } from "./contracts";

export type RuntimeSkillResource = {
  path: string;
  mimeType: string;
  byteSize: number;
  checksum: string;
  isText: boolean;
};

export type RuntimeSkillCatalogEntry = {
  skillId: string;
  name: string;
  description: string;
  ownerScope: "platform" | "institution";
  institutionId: string | null;
  revisionId: string;
  instructions: string;
  compatibility: string | null;
  resources: RuntimeSkillResource[];
  runtimeMetadata: LiveGovAgent["skills"][number]["runtimeMetadata"];
  fields: LiveGovAgent["skills"][number]["fields"];
  sortOrder: number;
};

export type SkillRuntimeDiagnostic = {
  code: string;
  skillId: string | null;
  revisionId: string | null;
  name: string | null;
  message: string;
};

export type ActivationResult =
  | { kind: "activated"; entry: RuntimeSkillCatalogEntry; wrapper: string }
  | { kind: "already_active"; skillId: string; revisionId: string }
  | { kind: "unavailable"; message: string };

export type GovSkillRegistry = {
  readonly catalog: ReadonlyArray<RuntimeSkillCatalogEntry>;
  readonly diagnostics: ReadonlyArray<SkillRuntimeDiagnostic>;
  readonly active: ReadonlyArray<RuntimeSkillCatalogEntry>;
  getState(): SkillActivationState;
  setState(state: SkillActivationState): void;
  isActive(skillId: string, revisionId: string): boolean;
  activate(name: string, conversationVersion: number): ActivationResult;
  reconcile(state: SkillActivationState, conversationVersion: number): SkillActivationState;
  formatWrapper(entry: RuntimeSkillCatalogEntry): string;
};

const MAX_RUNTIME_BODY_BYTES = 64 * 1024;

function canonicalName(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/-+/g, "-")
    .slice(0, 64)
    .replace(/-+$/g, "");
}

function ownerRank(entry: RuntimeSkillCatalogEntry): number {
  return entry.ownerScope === "institution" ? 1 : 0;
}

function diagnostic(
  code: string,
  message: string,
  entry: RuntimeSkillCatalogEntry | null,
): SkillRuntimeDiagnostic {
  return {
    code,
    message,
    skillId: entry?.skillId ?? null,
    revisionId: entry?.revisionId ?? null,
    name: entry?.name ?? null,
  };
}

function cloneState(state: SkillActivationState): SkillActivationState {
  return {
    schemaVersion: 1,
    activations: state.activations.map((activation) => ({ ...activation })),
  };
}

export function parseExplicitSkillMention(message: string): string | null {
  const token = message.trimStart().split(/\s+/, 1)[0] ?? "";
  const match = /^[$/]([a-z0-9]+(?:-[a-z0-9]+)*)$/.exec(token);
  return match?.[1] ?? null;
}

function wrapperFor(entry: RuntimeSkillCatalogEntry): string {
  const resourceRoot = `skill://${entry.skillId}@${entry.revisionId}/`;
  const manifest = entry.resources.map((resource) => ({
    ...resource,
    uri: `${resourceRoot}${resource.path}`,
  }));
  return [
    "<skill_content>",
    `<name>${entry.name}</name>`,
    `<description>${entry.description}</description>`,
    `<source>${resourceRoot}</source>`,
    `<compatibility>${entry.compatibility ?? ""}</compatibility>`,
    `<runtime_metadata>${JSON.stringify(entry.runtimeMetadata ?? {})}</runtime_metadata>`,
    `<fields>${JSON.stringify(entry.fields)}</fields>`,
    `<resources>${JSON.stringify(manifest)}</resources>`,
    "<instructions>",
    entry.instructions,
    "</instructions>",
    "</skill_content>",
  ].join("\n");
}

export function createGovSkillRegistry(
  live: LiveGovAgent,
  initialState?: SkillActivationState,
): GovSkillRegistry {
  const diagnostics: SkillRuntimeDiagnostic[] = [];
  const candidates: RuntimeSkillCatalogEntry[] = [];

  for (const [index, skill] of live.skills.entries()) {
    const revisionId = skill.packageRevisionId;
    const instructions = skill.instructions;
    const bytes = new TextEncoder().encode(instructions).byteLength;
    const name = canonicalName(skill.name);
    const entry: RuntimeSkillCatalogEntry = {
      skillId: skill.id,
      name,
      description: skill.description,
      ownerScope: skill.ownerScope === "institution" ? "institution" : "platform",
      institutionId: skill.institutionId ?? null,
      revisionId,
      instructions,
      compatibility: skill.compatibility ?? null,
      resources: (skill.resources ?? []).map((resource) => ({ ...resource })),
      runtimeMetadata: skill.runtimeMetadata,
      fields: skill.fields,
      sortOrder: skill.sortOrder ?? index,
    };
    if (!name || !entry.description.trim()) {
      diagnostics.push(
        diagnostic(
          "SKILL_METADATA_UNUSABLE",
          "Metadata Skill tidak lengkap; Skill tidak dimasukkan ke katalog.",
          entry,
        ),
      );
      continue;
    }
    if (bytes > MAX_RUNTIME_BODY_BYTES) {
      diagnostics.push(
        diagnostic(
          "SKILL_BODY_OMITTED",
          "Instruksi Skill melebihi 64 KiB dan tidak dimasukkan ke katalog runtime.",
          entry,
        ),
      );
      continue;
    }
    candidates.push(entry);
  }

  const selectedByName = new Map<string, RuntimeSkillCatalogEntry>();
  for (const candidate of candidates) {
    const existing = selectedByName.get(candidate.name);
    if (!existing) {
      selectedByName.set(candidate.name, candidate);
      continue;
    }
    const winner =
      ownerRank(candidate) > ownerRank(existing) ||
      (ownerRank(candidate) === ownerRank(existing) &&
        (candidate.sortOrder < existing.sortOrder ||
          (candidate.sortOrder === existing.sortOrder && candidate.skillId < existing.skillId)))
        ? candidate
        : existing;
    const loser = winner === candidate ? existing : candidate;
    selectedByName.set(candidate.name, winner);
    diagnostics.push(
      diagnostic(
        "SKILL_NAME_COLLISION",
        `Nama Skill '${candidate.name}' bentrok; entri dengan prioritas owner/sort deterministik dipilih.`,
        loser,
      ),
    );
  }

  const catalog = [...selectedByName.values()].sort(
    (left, right) =>
      left.sortOrder - right.sortOrder ||
      left.name.localeCompare(right.name) ||
      left.skillId.localeCompare(right.skillId),
  );
  let state = initialState
    ? cloneState(initialState)
    : { schemaVersion: 1 as const, activations: [] };

  const getActive = () =>
    state.activations
      .map((activation) =>
        catalog.find(
          (entry) =>
            entry.skillId === activation.skillId && entry.revisionId === activation.revisionId,
        ),
      )
      .filter((entry): entry is RuntimeSkillCatalogEntry => entry !== undefined);

  const registry: GovSkillRegistry = {
    catalog,
    diagnostics,
    get active() {
      return getActive();
    },
    getState() {
      return cloneState(state);
    },
    setState(next) {
      state = cloneState(skillActivationStateSchema.parse(next));
    },
    isActive(skillId, revisionId) {
      return state.activations.some(
        (activation) => activation.skillId === skillId && activation.revisionId === revisionId,
      );
    },
    activate(name, conversationVersion) {
      const entry = catalog.find((candidate) => candidate.name === name);
      if (!entry) return { kind: "unavailable", message: "Skill tidak tersedia pada runtime ini." };
      if (registry.isActive(entry.skillId, entry.revisionId)) {
        return { kind: "already_active", skillId: entry.skillId, revisionId: entry.revisionId };
      }
      if (state.activations.length >= 32) {
        return { kind: "unavailable", message: "Batas 32 Skill aktif telah tercapai." };
      }
      state = {
        schemaVersion: 1,
        activations: [
          ...state.activations,
          {
            skillId: entry.skillId,
            revisionId: entry.revisionId,
            activatedAtVersion: conversationVersion,
          },
        ],
      };
      return { kind: "activated", entry, wrapper: wrapperFor(entry) };
    },
    reconcile(inputState, _conversationVersion) {
      const next = {
        schemaVersion: 1 as const,
        activations: inputState.activations
          .filter((activation) =>
            catalog.some(
              (entry) =>
                entry.skillId === activation.skillId && entry.revisionId === activation.revisionId,
            ),
          )
          .slice(0, 32),
      };
      state = cloneState(next);
      return cloneState(next);
    },
    formatWrapper: wrapperFor,
  };
  return registry;
}
