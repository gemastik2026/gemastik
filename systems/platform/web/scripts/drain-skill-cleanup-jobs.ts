import { createSupabaseSkillRepository } from "@/lib/skills/repository";
import { runSkillPackageCleanup } from "@/lib/skills/cleanup";

const repository = createSupabaseSkillRepository();
const result = await runSkillPackageCleanup(repository, 25);
process.stdout.write(`${JSON.stringify({ event: "DRAIN_SKILL_CLEANUP", ...result })}\n`);
