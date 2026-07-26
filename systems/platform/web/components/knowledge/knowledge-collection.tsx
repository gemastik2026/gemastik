"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { ResponsiveCollection } from "@/components/admin/responsive-collection";
import { StatusBadge } from "@/components/admin/status-badge";

const dateTimeFormatter = new Intl.DateTimeFormat("id-ID", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Jakarta" });
const dateFormatter = new Intl.DateTimeFormat("id-ID", { dateStyle: "medium", timeZone: "Asia/Jakarta" });
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { KnowledgeSourceListItem } from "@/lib/knowledge/types";

const kindLabels = { file: "File", text: "Teks", url: "URL", web: "Web" } as const;

export function KnowledgeCollection({ institutionSlug, items, hasActiveJobs }: {
  institutionSlug: string;
  items: KnowledgeSourceListItem[];
  hasActiveJobs: boolean;
}) {
  const router = useRouter();
  useEffect(() => {
    if (!hasActiveJobs) return;
    const id = window.setInterval(() => router.refresh(), 1_500);
    return () => window.clearInterval(id);
  }, [hasActiveJobs, router]);
  const href = (id: string) => `/workspace/${institutionSlug}/knowledge/${id}`;
  return <ResponsiveCollection
    label="Daftar sumber pengetahuan"
    table={<Table><TableHeader><TableRow><TableHead>Judul</TableHead><TableHead>Tipe</TableHead><TableHead>Status</TableHead><TableHead>Diperbarui</TableHead></TableRow></TableHeader><TableBody>{items.map((item) => <TableRow key={item.id}><TableCell className="font-medium"><Link className="text-primary underline underline-offset-4" href={href(item.id)}>{item.title}</Link></TableCell><TableCell>{kindLabels[item.kind]}</TableCell><TableCell><StatusBadge status={item.status} /></TableCell><TableCell>{dateTimeFormatter.format(new Date(item.updatedAt))}</TableCell></TableRow>)}</TableBody></Table>}
    cards={items.map((item) => <Card key={item.id}><CardHeader><CardTitle><Link className="text-primary underline underline-offset-4" href={href(item.id)}>{item.title}</Link></CardTitle></CardHeader><CardContent className="grid grid-cols-2 gap-2 text-sm"><span>Tipe</span><span>{kindLabels[item.kind]}</span><span>Status</span><StatusBadge status={item.status} /><span>Diperbarui</span><span>{dateFormatter.format(new Date(item.updatedAt))}</span></CardContent></Card>)}
  />;
}
