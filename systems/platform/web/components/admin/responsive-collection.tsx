import type { ReactNode } from "react";

export function ResponsiveCollection({
  label,
  table,
  cards,
}: {
  label: string;
  table: ReactNode;
  cards: ReactNode;
}) {
  return (
    <section aria-label={label} className="management-frame--wide min-w-0">
      <div className="management-responsive-table overflow-x-auto">{table}</div>
      <div className="management-responsive-cards">{cards}</div>
    </section>
  );
}
