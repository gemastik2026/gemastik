import { createAdminSkillCleanupRepository } from "@/lib/skills/repository";
import { runSkillPackageCleanup } from "@/lib/skills/cleanup";
import type { SkillRepository } from "@/lib/skills/repository";

const repository = createAdminSkillCleanupRepository() as SkillRepository;
const result = await runSkillPackageCleanup(repository, 25);
process.stdout.write(`${JSON.stringify({ event: "DRAIN_SKILL_CLEANUP", ...result })}\n`);
