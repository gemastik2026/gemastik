import "server-only";

import { access, readFile, stat } from "node:fs/promises";
import { existsSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";

export const SKILL_CREATOR_TOOLKIT_MOUNT = "/opt/skill-creator-toolkit";
const TOOLKIT_PACKAGE = "skills-reference/openai-skill-creator";

export class CreatorToolkitError extends Error {
  constructor(readonly code: "CREATOR_TOOLKIT_UNAVAILABLE" | "CREATOR_TOOLKIT_PATH_INVALID", message: string) {
    super(message);
    this.name = "CreatorToolkitError";
  }
}

function candidateRoots(): string[] {
  const configured = process.env.SKILL_CREATOR_TOOLKIT_DIR?.trim();
  return [
    configured,
    SKILL_CREATOR_TOOLKIT_MOUNT,
    resolve(process.cwd(), TOOLKIT_PACKAGE),
    resolve(process.cwd(), "../../../", TOOLKIT_PACKAGE),
  ].filter((candidate): candidate is string => Boolean(candidate));
}

export function getSkillCreatorToolkitRoot(): string {
  for (const candidate of candidateRoots()) {
    try {
      if (existsSync(candidate) && statSync(candidate).isDirectory()) return candidate;
    } catch {
      // Continue to the next deployment layout candidate.
    }
  }
  throw new CreatorToolkitError("CREATOR_TOOLKIT_UNAVAILABLE", "Toolkit Skill Creator tidak tersedia di server.");
}

function safeToolkitPath(root: string, requestedPath: string): string {
  if (requestedPath.length === 0 || requestedPath.includes("\0") || isAbsolute(requestedPath)) {
    throw new CreatorToolkitError("CREATOR_TOOLKIT_PATH_INVALID", "Path toolkit tidak valid.");
  }
  const resolved = resolve(root, requestedPath.replaceAll("\\", "/"));
  const boundary = relative(root, resolved);
  if (boundary === "" || boundary === ".." || boundary.startsWith(`..` + "/") || isAbsolute(boundary)) {
    throw new CreatorToolkitError("CREATOR_TOOLKIT_PATH_INVALID", "Path toolkit keluar dari boundary.");
  }
  return resolved;
}

export async function readSkillCreatorToolkitFile(requestedPath: string): Promise<string> {
  const root = getSkillCreatorToolkitRoot();
  const resolved = safeToolkitPath(root, requestedPath);
  try {
    const metadata = await stat(resolved);
    if (!metadata.isFile()) throw new Error("not a file");
    await access(resolved);
    return await readFile(resolved, "utf8");
  } catch (error) {
    if (error instanceof CreatorToolkitError) throw error;
    throw new CreatorToolkitError("CREATOR_TOOLKIT_UNAVAILABLE", "File toolkit tidak dapat dibaca.");
  }
}
