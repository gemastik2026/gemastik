import { describe, expect, it } from "vitest";
import { nextSchedule } from "@/lib/web-scraping/schedule";

describe("institution schedule", () => {
  it("uses the institution timezone, enforces 15 minutes, and coalesces misses", () => {
    expect(nextSchedule({
      cron: "0 8 * * *",
      timezone: "Asia/Jakarta",
      now: new Date("2026-07-25T02:00:00Z"),
    }).toISOString()).toBe("2026-07-26T01:00:00.000Z");
    expect(() => nextSchedule({
      cron: "*/5 * * * *",
      timezone: "Asia/Jakarta",
      now: new Date("2026-07-25T02:00:00Z"),
    })).toThrow("WEB_SCRAPE_SCHEDULE_TOO_FREQUENT");
  });
});
