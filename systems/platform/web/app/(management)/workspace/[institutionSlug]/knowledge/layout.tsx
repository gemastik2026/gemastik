import type { ReactNode } from "react";
import { requireInstitutionAdmin } from "@/lib/auth/access";
import {
  createKnowledgeRouteDescriptor,
  createWorkspaceKnowledgeContext,
} from "@/lib/knowledge/context";
import { KnowledgePortalFrame } from "@/components/knowledge/knowledge-portal-frame";

export default async function WorkspaceKnowledgeLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ institutionSlug: string }>;
}) {
  const { institutionSlug } = await params;
  const context = createWorkspaceKnowledgeContext(
    await requireInstitutionAdmin(institutionSlug),
    institutionSlug,
  );
  return (
    <KnowledgePortalFrame context={createKnowledgeRouteDescriptor(context)}>
      {children}
    </KnowledgePortalFrame>
  );
}
