import type { VersionDiffRow } from "./types";

type JsonRecord = Record<string, unknown>;

const rootKeys = ["id", "name", "description", "instructions", "fallbackMessage"] as const;
const skillKeys = ["id", "name", "description", "instructions", "active", "sortOrder"] as const;
const fieldKeys = ["id", "fieldKey", "label", "fieldType", "required", "sortOrder"] as const;
const scopeKeys = ["sourceId", "required"] as const;
const toolKeys = ["toolId", "required", "mutation", "requiresConfirmation"] as const;
const scenarioKeys = ["id", "name", "input", "required"] as const;
const assertionScalarKeys = ["citationRequired", "expectedSkillId", "expectedStatus"] as const;
const validationScalarKeys = ["minLength", "maxLength", "pattern"] as const;

function record(value: unknown): JsonRecord {
  return value && typeof value === "object" && !Array.isArray(value) ? value as JsonRecord : {};
}

function pick(source: JsonRecord, keys: readonly string[]) {
  return Object.fromEntries(keys.flatMap((key) => {
    const value = source[key];
    return value === null || ["string", "number", "boolean"].includes(typeof value) ? [[key, value]] : [];
  }));
}

function mapRecords(value: unknown, mapper: (item: JsonRecord) => JsonRecord) {
  return Array.isArray(value) ? value.map((item) => mapper(record(item))) : [];
}

function stringArray(source: JsonRecord, key: string) {
  const value = source[key];
  return Array.isArray(value) && value.every((item) => typeof item === "string") ? { [key]: [...value] } : {};
}

function safeSnapshot(value: unknown): JsonRecord {
  const source = record(value);
  return {
    ...pick(source, rootKeys),
    skills: mapRecords(source.skills, (skill) => ({
      ...pick(skill, skillKeys),
      fields: mapRecords(skill.fields, (field) => ({
        ...pick(field, fieldKeys),
        validation: {
          ...pick(record(field.validation), validationScalarKeys),
          ...stringArray(record(field.validation), "options"),
        },
      })),
      knowledge: mapRecords(skill.knowledge, (scope) => pick(scope, scopeKeys)),
      tools: mapRecords(skill.tools, (tool) => pick(tool, toolKeys)),
    })),
    agentKnowledge: mapRecords(source.agentKnowledge, (scope) => pick(scope, scopeKeys)),
    scenarios: mapRecords(source.scenarios, (scenario) => ({
      ...pick(scenario, scenarioKeys),
      assertions: {
        ...pick(record(scenario.assertions), assertionScalarKeys),
        ...stringArray(record(scenario.assertions), "allowedToolIds"),
        ...stringArray(record(scenario.assertions), "deniedToolIds"),
      },
    })),
  };
}

function equal(left: unknown, right: unknown) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function walk(left: unknown, right: unknown, path: string, rows: VersionDiffRow[]) {
  if (equal(left, right)) return;
  if (Array.isArray(left) || Array.isArray(right)) {
    const leftArray = Array.isArray(left) ? left : [];
    const rightArray = Array.isArray(right) ? right : [];
    const length = Math.max(leftArray.length, rightArray.length);
    for (let index = 0; index < length; index += 1) {
      walk(leftArray[index], rightArray[index], `${path}[${index}]`, rows);
    }
    return;
  }
  if ((left && typeof left === "object") || (right && typeof right === "object")) {
    const leftRecord = record(left);
    const rightRecord = record(right);
    const keys = [...new Set([...Object.keys(leftRecord), ...Object.keys(rightRecord)])].sort();
    for (const key of keys) walk(leftRecord[key], rightRecord[key], path ? `${path}.${key}` : key, rows);
    return;
  }
  rows.push({ path, before: left, after: right });
}

export function diffSnapshots(left: unknown, right: unknown): VersionDiffRow[] {
  const rows: VersionDiffRow[] = [];
  walk(safeSnapshot(left), safeSnapshot(right), "", rows);
  return rows.sort((a, b) => a.path.localeCompare(b.path));
}
