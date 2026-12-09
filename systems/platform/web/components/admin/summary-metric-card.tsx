import type { LucideIcon } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

type SummaryMetricValue = number | null;

export function SummaryMetricCard({
  title,
  icon: Icon,
  values,
}: {
  title: string;
  icon: LucideIcon;
  values: Array<[string, SummaryMetricValue]>;
}) {
  return (
    <Card data-testid="summary-metric-card">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Icon aria-hidden="true" className="size-5" />
          {title}
        </CardTitle>
      </CardHeader>
      <CardContent>
        <dl className="grid grid-cols-2 gap-3">
          {values.map(([label, value]) => (
            <div key={label}>
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="text-xl font-medium">
                {value === null ? "—" : value.toLocaleString("id-ID")}
              </dd>
            </div>
          ))}
        </dl>
      </CardContent>
    </Card>
  );
}
