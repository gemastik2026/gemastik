import type { SkillRepository } from "./repository";

export async function runSkillPackageCleanup(repository: SkillRepository, limit = 25) {
  const jobs = await repository.claimCleanupJobs(limit);
  for (const job of jobs) {
    try {
      await repository.removeObjects(job.objectKeys);
      await repository.completeCleanupJob(job.id);
    } catch (error) {
      await repository.failCleanupJob(
        job.id,
        error instanceof Error ? error.message.slice(0, 300) : "unknown cleanup failure",
      );
    }
  }
  return { claimed: jobs.length };
}
