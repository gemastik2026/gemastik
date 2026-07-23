import { describe, expect, it, vi } from "vitest";
import { runSkillPackageCleanup } from "@/lib/skills/cleanup";
import type { SkillRepository } from "@/lib/skills/repository";

it("removes claimed keys idempotently and records failures for retry", async () => {
  const repository = {
    claimCleanupJobs: vi.fn().mockResolvedValue([
      { id: "job-1", objectKeys: ["a", "b"] },
      { id: "job-2", objectKeys: ["c"] },
    ]),
    removeObjects: vi.fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("storage unavailable")),
    completeCleanupJob: vi.fn().mockResolvedValue(undefined),
    failCleanupJob: vi.fn().mockResolvedValue(undefined),
  } as unknown as SkillRepository;
  await runSkillPackageCleanup(repository, 25);
  expect(repository.completeCleanupJob).toHaveBeenCalledWith("job-1");
  expect(repository.failCleanupJob).toHaveBeenCalledWith("job-2", "storage unavailable");
});
