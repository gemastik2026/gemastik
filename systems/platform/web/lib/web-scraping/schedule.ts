import { CronExpressionParser } from "cron-parser";

export function nextSchedule(input: {
  cron: string;
  timezone: string;
  now: Date;
}) {
  const expression = CronExpressionParser.parse(input.cron, {
    currentDate: input.now,
    tz: input.timezone,
  });
  const first = expression.next().toDate();
  const second = expression.next().toDate();
  if (second.getTime() - first.getTime() < 15 * 60_000) {
    throw new Error("WEB_SCRAPE_SCHEDULE_TOO_FREQUENT");
  }
  return first;
}
