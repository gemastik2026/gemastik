import { RedirectAgent } from "./redirect-agent";

export default async function WorkspaceAgentPage({
  params,
}: {
  params: Promise<{ institutionSlug: string }>;
}) {
  const { institutionSlug } = await params;
  return <RedirectAgent institutionSlug={institutionSlug} />;
}
