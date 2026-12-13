import { describe, expect, it } from "vitest";
import { durationSeconds, formatDuration } from "@/lib/duration";

describe("calendar duration formatting", () => {
  it("keeps positive sub-minute durations under one minute", () => {
    expect(formatDuration(1)).toBe("<1 menit");
    expect(formatDuration(59.9)).toBe("<1 menit");
    expect(formatDuration(0)).toBe("<1 menit");
  });

  it("formats the documented examples without trailing zero units", () => {
    expect(formatDuration(60)).toBe("1 menit");
    expect(formatDuration(2 * 60 * 60)).toBe("2 jam");
    expect(formatDuration(2 * 60 * 60 + 15 * 60)).toBe("2 jam 15 menit");
    expect(formatDuration(24 * 60 * 60 + 4 * 60 * 60)).toBe("1 hari 4 jam");
    expect(formatDuration(3 * 24 * 60 * 60 + 4 * 60 * 60)).toBe("3 hari 4 jam");
    expect(formatDuration(5 * 24 * 60 * 60)).toBe("5 hari");
  });

  it("returns Tidak tercatat when an endpoint is missing", () => {
    expect(formatDuration(null)).toBe("Tidak tercatat");
    expect(durationSeconds("2026-08-10T08:00:00Z", null)).toBeNull();
    expect(durationSeconds("2026-08-10T08:00:00Z", "2026-08-10T10:00:00Z")).toBe(7_200);
  });
});
