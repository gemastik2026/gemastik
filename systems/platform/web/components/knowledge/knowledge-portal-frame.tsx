import type { ReactNode } from "react";
import { KnowledgeNavigation } from "./knowledge-navigation";
import type { KnowledgeRouteContext } from "./knowledge-route-context";

export function KnowledgePortalFrame({ context, active = "sources", children }: {
  context: KnowledgeRouteContext;
  active?: "sources" | "web-scraping";
  children: ReactNode;
}) {
  return (
    <>
      <div className="mb-4 space-y-1">
        <p className="text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground">KNOWLEDGE GLOBAL</p>
        <p className="text-base leading-6 text-foreground">Basis pengetahuan global untuk semua Agent dan instansi.</p>
      </div>
      <KnowledgeNavigation routeContext={context} active={active} />
      {children}
    </>
  );
}
