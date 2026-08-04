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
      <div className="mb-2">
        <p className="text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground">Knowledge Global</p>
        <p className="text-sm text-muted-foreground">Perubahan published berlaku untuk semua Agent dan instansi.</p>
      </div>
      <KnowledgeNavigation routeContext={context} active={active} />
      {children}
    </>
  );
}
