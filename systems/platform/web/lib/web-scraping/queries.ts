import "server-only";

import { z } from "zod";
import { parseCursor, readSearchParam, type SearchParamValue, type StableCursor } from "@/lib/management/query";
import type { ScrapeConfigState, CandidateState } from "./types";

const validCandidateStates = ["discovered", "fetching", "processing", "ready_for_review", "kept", "discarded", "failed", "retrying", "expired"] as const;
const validConfigStates = ["active", "paused", "disabled"] as const;
const validChangeLabels = ["new", "changed", "unchanged"] as const;
const validRunStates = ["queued", "claimed", "acquiring", "running", "completed", "completed_with_errors", "failed", "cancelled"] as const;

export type ConfigurationQuery = {
  state?: ScrapeConfigState;
  search?: string;
  cursor: StableCursor | null;
  limit: 25;
};

export function parseConfigurationQuery(input: Record<string, SearchParamValue>): ConfigurationQuery {
  const stateValue = readSearchParam(input.state);
  const state = validConfigStates.includes(stateValue as ScrapeConfigState) ? stateValue as ScrapeConfigState : undefined;
  const search = readSearchParam(input.search)?.slice(0, 120);
  let cursor: StableCursor | null = null;
  try {
    cursor = parseCursor(readSearchParam(input.cursor));
    cursor = cursor ? (z.iso.datetime({ offset: true }).safeParse(cursor.value).success && z.uuid().safeParse(cursor.id).success ? cursor : null) : null;
  } catch { cursor = null; }
  return { state, search, cursor, limit: 25 };
}

export type RunQuery = {
  state?: string;
  configId?: string;
  cursor: StableCursor | null;
  limit: 25;
};

export function parseRunQuery(input: Record<string, SearchParamValue>): RunQuery {
  const stateValue = readSearchParam(input.state);
  const state = stateValue !== undefined && (validRunStates as readonly string[]).includes(stateValue) ? stateValue : undefined;
  const configId = readSearchParam(input.configId);
  let cursor: StableCursor | null = null;
  try {
    cursor = parseCursor(readSearchParam(input.cursor));
    cursor = cursor ? (z.iso.datetime({ offset: true }).safeParse(cursor.value).success && z.uuid().safeParse(cursor.id).success ? cursor : null) : null;
  } catch { cursor = null; }
  return { state, configId, cursor, limit: 25 };
}

export type ResultQuery = {
  state?: CandidateState;
  change?: string;
  mediaType?: string;
  configId?: string;
  runId?: string;
  domain?: string;
  cursor: StableCursor | null;
  limit: 25;
};

export function parseResultQuery(input: Record<string, SearchParamValue>): ResultQuery {
  const stateValue = readSearchParam(input.state);
  const state = validCandidateStates.includes(stateValue as CandidateState) ? stateValue as CandidateState : undefined;
  const changeValue = readSearchParam(input.change);
  const change = changeValue !== undefined && (validChangeLabels as readonly string[]).includes(changeValue) ? changeValue : undefined;
  const mediaValue = readSearchParam(input.media);
  const mediaType = mediaValue && /^[\w-]+\/[\w.+-]+$/.test(mediaValue) ? mediaValue : undefined;
  const configId = readSearchParam(input.configId);
  const runId = readSearchParam(input.runId);
  const domain = readSearchParam(input.domain);
  return { state, change, mediaType, configId, runId, domain, cursor: null, limit: 25 };
}
