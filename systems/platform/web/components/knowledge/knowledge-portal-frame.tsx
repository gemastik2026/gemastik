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
      <KnowledgeNavigation routeContext={context} active={active} />
      {children}
    </>
  );
}
