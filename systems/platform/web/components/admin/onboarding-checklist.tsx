import Link from "next/link";
import { CheckCircle2, Circle } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { t } from "@/lib/i18n";

export type OnboardingItem = { label: string; complete: boolean; href: string };

export function OnboardingChecklist({
  institutionSlug,
  items,
}: {
  institutionSlug: string;
  items: OnboardingItem[];
}) {
  const completed = items.filter((item) => item.complete).length;
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("ui.kesiapan-workspace.075c7b68")}</CardTitle>
        <CardDescription>{t("ui.lengkapi-seluruh-bagian-sebelum-.04b2f8bc")}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <p role="status">
          {completed} dari {items.length} selesai
        </p>
        <ul className="flex flex-col gap-3">
          {items.map((item) => (
            <li key={item.label}>
              <Link
                className="flex items-center gap-2 underline-offset-4 hover:underline"
                href={`/workspace/${institutionSlug}${item.href}`}
              >
                {item.complete ? (
                  <CheckCircle2 aria-hidden="true" className="size-4" />
                ) : (
                  <Circle aria-hidden="true" className="size-4" />
                )}
                <span>
                  {item.complete ? "Selesai" : "Belum selesai"} — {item.label}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
