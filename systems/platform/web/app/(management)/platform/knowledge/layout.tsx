import type { ReactNode } from "react";
import { requirePlatformAdmin } from "@/lib/auth/access";
import {
  createPlatformKnowledgeContext,
  createKnowledgeRouteDescriptor,
} from "@/lib/knowledge/context";
import { KnowledgePortalFrame } from "@/components/knowledge/knowledge-portal-frame";

export default async function PlatformKnowledgeLayout({ children }: { children: ReactNode }) {
  const actor = await requirePlatformAdmin();
  const context = createPlatformKnowledgeContext(actor);
  const descriptor = createKnowledgeRouteDescriptor(context);
  return <KnowledgePortalFrame context={descriptor}>{children}</KnowledgePortalFrame>;
}
