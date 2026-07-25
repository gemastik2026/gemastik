"use client";

import { useRouter } from "next/navigation";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

export type WorkspaceOption = { slug: string; name: string; logoUrl?: string };

export function WorkspaceSwitcher({ currentSlug, workspaces }: { currentSlug: string; workspaces: WorkspaceOption[] }) {
  const router = useRouter();
  if (workspaces.length < 2) return null;
  return <Select value={currentSlug} onValueChange={(slug) => { if (typeof slug === "string") router.push(`/workspace/${slug}`); }}>
    <SelectTrigger aria-label="Pilih workspace" className="w-full"><SelectValue /></SelectTrigger>
    <SelectContent><SelectGroup>{workspaces.map((workspace) => <SelectItem key={workspace.slug} value={workspace.slug}>{workspace.name}</SelectItem>)}</SelectGroup></SelectContent>
  </Select>;
}
