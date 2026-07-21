import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export function PageHeader({
  title,
  description,
  action,
  status,
  wide = false,
}: {
  title: string;
  description: string;
  action?: ReactNode;
  status?: ReactNode;
  wide?: boolean;
}) {
  return <header className={cn("management-page-header management-frame", wide && "management-frame--wide")}>
    <div className="min-w-0">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl leading-tight md:text-3xl">{title}</h1>
        {status}
      </div>
      <p>{description}</p>
    </div>
    {action ? <div className="shrink-0">{action}</div> : null}
  </header>;
}
