import { runSkillPackageCleanup } from "@/lib/skills/cleanup";
import { createSupabaseSkillRepository } from "@/lib/skills/repository";

const result = await runSkillPackageCleanup(createSupabaseSkillRepository(), 25);
process.stdout.write(`${JSON.stringify({ event: "SKILL_PACKAGE_CLEANUP", ...result })}\n`);
