import { Link } from "react-router-dom";
import { cn } from "@/lib/utils";

export type CollectionTab = {
  label: string;
  to: string;
  active: boolean;
  count?: number | null;
};

type CollectionTabsProps = {
  ariaLabel: string;
  tabs: CollectionTab[];
};

/**
 * Route-driven tabs for the queue and history views of one service module.
 * The active tab is derived from the current URL, never from local state.
 */
export function CollectionTabs({ ariaLabel, tabs }: CollectionTabsProps) {
  return (
    <nav aria-label={ariaLabel} className="flex items-center gap-1 border-b border-border">
      {tabs.map((tab) => (
        <Link
          key={tab.to}
          to={tab.to}
          aria-current={tab.active ? "page" : undefined}
          className={cn(
            "-mb-px inline-flex h-10 items-center gap-2 border-b-2 border-transparent px-3 text-sm font-medium text-muted-foreground transition-colors",
            "hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
            tab.active && "border-primary font-semibold text-primary",
          )}
        >
          {tab.label}
          {tab.count === null || tab.count === undefined ? null : (
            <span
              className={cn(
                "rounded-full px-1.5 py-0.5 text-xs font-semibold tabular-nums",
                tab.active ? "bg-accent text-primary" : "bg-muted text-muted-foreground",
              )}
            >
              {tab.count}
            </span>
          )}
        </Link>
      ))}
    </nav>
  );
}
