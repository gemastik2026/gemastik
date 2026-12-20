import type { ReactNode } from "react";
import { AlertCircle, Inbox, SearchX } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";

export function PageState({
  kind,
  title,
  description,
  action,
}: {
  kind: "empty" | "filtered-empty" | "error";
  title: string;
  description: string;
  action?: ReactNode | undefined;
}) {
  if (kind === "error")
    return (
      <Alert role="alert" variant="destructive">
        <AlertCircle aria-hidden="true" />
        <AlertTitle>{title}</AlertTitle>
        <AlertDescription>{description}</AlertDescription>
        {action}
      </Alert>
    );
  const Icon = kind === "filtered-empty" ? SearchX : Inbox;
  return (
    <div role="status" className="flex flex-col items-center gap-4 py-12 text-center">
      <Icon aria-hidden="true" className="size-12 text-muted-foreground" />
      <div>
        <p className="text-lg font-medium">{title}</p>
        <p className="text-sm text-muted-foreground">{description}</p>
      </div>
      {action}
    </div>
  );
}
