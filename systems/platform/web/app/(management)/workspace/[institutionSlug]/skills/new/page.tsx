import { redirect } from "next/navigation";

export default async function NewWorkspaceSkillPage({
  params,
}: {
  params: Promise<{ institutionSlug: string }>;
}) {
  const { institutionSlug } = await params;
  redirect(`/workspace/${institutionSlug}/skills`);
}
