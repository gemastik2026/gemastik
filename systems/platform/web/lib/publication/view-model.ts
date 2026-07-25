import type { PublishCheckCode, PublishedVersion } from "./types";

export type VersionSelection = {
  from: PublishedVersion | null;
  to: PublishedVersion | null;
};

export function resolveVersionSelection(
  versions: PublishedVersion[],
  raw: { from?: string; to?: string },
): VersionSelection {
  if (versions.length === 0) return { from: null, to: null };
  const newest = versions[0];
  const oldest = versions[versions.length - 1];
  const from = raw.from ? versions.find((v) => v.id === raw.from) ?? null : null;
  const to = raw.to ? versions.find((v) => v.id === raw.to) ?? null : null;
  return {
    from: from ?? oldest,
    to: to ?? newest,
  };
}

const diffPathLabels: Record<string, string> = {
  name: "Nama agent",
  description: "Deskripsi",
  instructions: "Instruksi",
  fallbackMessage: "Pesan fallback",
  "skills": "Skill",
  "skills[].name": "Nama skill",
  "skills[].description": "Deskripsi skill",
  "skills[].instructions": "Instruksi skill",
  "skills[].active": "Status aktif",
  "skills[].sortOrder": "Urutan skill",
  "skills[].fields[].label": "Label field",
  "skills[].fields[].fieldKey": "Kunci field",
  "skills[].fields[].fieldType": "Tipe field",
  "skills[].fields[].required": "Field wajib",
  "skills[].fields[].sortOrder": "Urutan field",
  "skills[].fields[].validation.minLength": "Panjang minimum",
  "skills[].fields[].validation.maxLength": "Panjang maksimum",
  "skills[].fields[].validation.pattern": "Pola regex",
  "skills[].fields[].validation.options": "Opsi pilihan",
  "skills[].knowledge[].sourceId": "Sumber pengetahuan",
  "skills[].knowledge[].required": "Pengetahuan wajib",
  "skills[].tools[].toolId": "Tool MCP",
  "skills[].tools[].required": "Tool wajib",
  "skills[].tools[].mutation": "Mutasikan data",
  "skills[].tools[].requiresConfirmation": "Perlu konfirmasi",
  "agentKnowledge[].sourceId": "Sumber pengetahuan agent",
  "agentKnowledge[].required": "Pengetahuan agent wajib",
  "scenarios[].name": "Nama skenario",
  "scenarios[].input": "Input skenario",
  "scenarios[].required": "Skenario wajib",
  "scenarios[].assertions.citationRequired": "Sitasi wajib",
  "scenarios[].assertions.expectedSkillId": "Skill yang diharapkan",
  "scenarios[].assertions.expectedStatus": "Status yang diharapkan",
  "scenarios[].assertions.allowedToolIds": "Tool yang diizinkan",
  "scenarios[].assertions.deniedToolIds": "Tool yang dilarang",
};

function stripIndex(pattern: string): string {
  return pattern.replace(/\[\d+\]/g, "[]");
}

export function labelDiffPath(path: string): string {
  const normalized = stripIndex(path);
  if (diffPathLabels[normalized]) return diffPathLabels[normalized];
  const parts = normalized.split(".");
  for (let i = parts.length; i > 0; i--) {
    const prefix = parts.slice(0, i).join(".");
    if (diffPathLabels[prefix]) {
      const suffix = parts.slice(i).join(".");
      return suffix ? `${diffPathLabels[prefix]} — ${suffix}` : diffPathLabels[prefix];
    }
  }
  return path;
}

const blockerRecoveryRoutes: Record<PublishCheckCode, string> = {
  IDENTITY_COMPLETE: "/workspace/${slug}/agents/${agentId}/edit",
  ACTIVE_SKILL: "/workspace/${slug}/agents/${agentId}/edit",
  FIELD_RULES: "/workspace/${slug}/agents/${agentId}/edit",
  REQUIRED_KNOWLEDGE_READY: "/workspace/${slug}/knowledge",
  REQUIRED_TOOLS_READY: "/workspace/${slug}/mcp",
  MCP_HEALTHY: "/workspace/${slug}/mcp",
  REQUIRED_SCENARIOS_PASSED: "/workspace/${slug}/agents/${agentId}/scenarios",
  DOCUMENT_POLICY_MAPPINGS: "/workspace/${slug}/mcp",
};

export function publicationBlockerHref(
  slug: string,
  agentId: string,
  code: PublishCheckCode,
): string {
  const template = blockerRecoveryRoutes[code];
  if (!template) return `/workspace/${slug}/agents/${agentId}/edit`;
  return template.replace("${slug}", slug).replace("${agentId}", agentId);
}
