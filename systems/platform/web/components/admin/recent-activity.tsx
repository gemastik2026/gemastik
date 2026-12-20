import { StatusBadge } from "@/components/admin/status-badge";
import type { SummaryActivityState } from "@/lib/management/summary";

const dateTimeFormatter = new Intl.DateTimeFormat("id-ID", {
  dateStyle: "medium",
  timeStyle: "medium",
  timeZone: "Asia/Jakarta",
});

export function RecentActivity({
  activity,
  showOwner = false,
}: {
  activity: SummaryActivityState;
  showOwner?: boolean | undefined;
}) {
  return (
    <section aria-labelledby="recent-activity-title">
      <h2 id="recent-activity-title" className="text-xl">
        Aktivitas terbaru
      </h2>
      {activity.status === "unavailable" ? (
        <div
          role="status"
          className="mt-4 rounded-[20px] border border-border p-4 text-muted-foreground"
        >
          Aktivitas terbaru tidak dapat dimuat.
        </div>
      ) : activity.items.length === 0 ? (
        <div
          role="status"
          className="mt-4 rounded-[20px] border border-border p-4 text-muted-foreground"
        >
          Belum ada aktivitas terbaru.
        </div>
      ) : (
        <ol className="mt-4 grid gap-3">
          {activity.items.map((event) => (
            <li key={event.id} className="rounded-[20px] border border-border p-4">
              <div className="flex flex-wrap items-center gap-2">
                <strong>{event.action}</strong>
                <StatusBadge status={event.result} />
              </div>
              <p className="text-sm text-muted-foreground">
                {event.objectType}
                {showOwner && event.ownerLabel ? (
                  <>
                    {" "}
                    · <span data-owner-label>Pemilik: {event.ownerLabel}</span>
                  </>
                ) : null}
                {" · "}
                <time dateTime={event.createdAt}>
                  {dateTimeFormatter.format(new Date(event.createdAt))}
                </time>
              </p>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
