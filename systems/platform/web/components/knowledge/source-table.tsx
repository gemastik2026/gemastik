"use client";

import Link from "next/link";
import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { StatusBadge } from "@/components/admin/status-badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { KnowledgeSourceListItem } from "@/lib/knowledge/types";

const kindLabels = { file: "File", text: "Teks", url: "URL", web: "Web" } as const;

export function SourceTable({ sources, institutionSlug }: { sources: KnowledgeSourceListItem[]; institutionSlug: string }) {
  const router = useRouter();
  const indexing = sources.some((source) => source.status === "pending" || source.status === "processing");
  useEffect(() => {
    if (!indexing) return;
    const refresh = window.setInterval(() => router.refresh(), 1_500);
    return () => window.clearInterval(refresh);
  }, [indexing, router]);
  const href = (id: string) => `/workspace/${institutionSlug}/knowledge/${id}`;
  return <>
    <div className="hidden md:block"><Table><TableHeader><TableRow><TableHead>Judul</TableHead><TableHead>Tipe</TableHead><TableHead>Status</TableHead><TableHead>Revisi</TableHead><TableHead>Diperbarui</TableHead></TableRow></TableHeader><TableBody>{sources.map((source) => <TableRow key={source.id}><TableCell className="font-medium"><Link className="underline underline-offset-4" href={href(source.id)}>{source.title}</Link></TableCell><TableCell>{kindLabels[source.kind]}</TableCell><TableCell><StatusBadge status={source.status} /></TableCell><TableCell>{source.revisionNumber}</TableCell><TableCell>{new Intl.DateTimeFormat("id-ID", { dateStyle: "medium", timeStyle: "short" }).format(new Date(source.updatedAt))}</TableCell></TableRow>)}</TableBody></Table></div>
    <div className="grid gap-3 md:hidden">{sources.map((source) => <Card key={source.id}><CardHeader><CardTitle><Link className="underline underline-offset-4" href={href(source.id)}>{source.title}</Link></CardTitle></CardHeader><CardContent className="grid grid-cols-2 gap-2 text-sm"><span>Tipe</span><span>{kindLabels[source.kind]}</span><span>Status</span><StatusBadge status={source.status} /><span>Revisi</span><span>{source.revisionNumber}</span><span>Diperbarui</span><span>{new Intl.DateTimeFormat("id-ID", { dateStyle: "medium" }).format(new Date(source.updatedAt))}</span></CardContent></Card>)}</div>
  </>;
}
