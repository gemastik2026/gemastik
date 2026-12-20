import type { ReactNode } from "react";

export function PageHeader({
  title,
  description,
  action,
  status,
}: {
  title: string;
  description: string;
  action?: ReactNode | undefined;
  status?: ReactNode | undefined;
}) {
  return (
    <header className="management-page-header">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-2xl leading-tight">{title}</h1>
          {status}
        </div>
        <p>{description}</p>
      </div>
      {action ? <div className="shrink-0">{action}</div> : null}
    </header>
  );
}
