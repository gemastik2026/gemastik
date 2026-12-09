import { createAdminSkillCleanupRepository } from "@/lib/skills/repository";

const repository = createAdminSkillCleanupRepository();
const jobs = await repository.claimCleanupJobs(25);
for (const job of jobs) {
  try {
    await repository.removeObjects(job.objectKeys);
    await repository.completeCleanupJob(job.id);
  } catch (error) {
    await repository.failCleanupJob(
      job.id,
      error instanceof Error ? error.message.slice(0, 300) : "unknown error",
    );
  }
}
const result = { processed: jobs.length };
process.stdout.write(`${JSON.stringify({ event: "SKILL_PACKAGE_CLEANUP", ...result })}\n`);
