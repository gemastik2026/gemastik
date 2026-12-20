import type { ReactNode } from "react";
import { KnowledgeNavigation } from "./knowledge-navigation";
import type { KnowledgeRouteContext } from "./knowledge-route-context";

export function KnowledgePortalFrame({
  context,
  active,
  children,
}: {
  context: KnowledgeRouteContext;
  active?: "sources" | "web-scraping" | undefined;
  children: ReactNode;
}) {
  return (
    <>
      <KnowledgeNavigation routeContext={context} active={active} />
      {children}
    </>
  );
}
