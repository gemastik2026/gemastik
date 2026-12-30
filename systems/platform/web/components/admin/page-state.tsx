"use client";

import type { ReactNode } from "react";
import EmptyState from "@atlaskit/empty-state";
import SectionMessage from "@atlaskit/section-message";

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
      <div role="alert" className="management-state management-state--error">
        <SectionMessage appearance="error" title={title} headingLevel="h2">
          <div>
            <p>{description}</p>
            {action ? <div className="management-state__action">{action}</div> : null}
          </div>
        </SectionMessage>
      </div>
    );
  return (
    <div role="status" className="management-state management-state--empty">
      <EmptyState
        header={title}
        description={description}
        primaryAction={action ?? undefined}
        headingLevel={2}
      />
    </div>
  );
}
