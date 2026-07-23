import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { ResponsiveCollection } from "@/components/admin/responsive-collection";
import { StatusBadge } from "@/components/admin/status-badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { AgentCollectionItem } from "@/lib/agents/queries";

function versionLabel(item: AgentCollectionItem) {
  return item.activeVersionNumber === null ? "Belum ada versi aktif" : `Versi aktif ${item.activeVersionNumber}`;
}

export function AgentCollection({ institutionSlug, items }: { institutionSlug: string; items: AgentCollectionItem[] }) {
  const href = (id: string) => `/workspace/${institutionSlug}/agent/${id}`;
  return <ResponsiveCollection
    label="Daftar agent"
    table={<Table><TableHeader><TableRow><TableHead>Agent</TableHead><TableHead>Status</TableHead><TableHead>Versi</TableHead><TableHead>Diperbarui</TableHead><TableHead className="text-right">Tindakan</TableHead></TableRow></TableHeader><TableBody>{items.map((item) => <TableRow key={item.id}><TableCell><strong>{item.name}</strong><span className="block max-w-xl text-sm text-muted-foreground">{item.description || "Belum ada deskripsi."}</span></TableCell><TableCell><StatusBadge status={item.status} /></TableCell><TableCell>{versionLabel(item)}</TableCell><TableCell><time dateTime={item.updatedAt}>{new Date(item.updatedAt).toLocaleString("id-ID")}</time></TableCell><TableCell className="text-right"><Button variant="outline" render={<Link aria-label={`Buka ${item.name}`} href={href(item.id)} />}>Buka editor<ArrowRight aria-hidden="true" /></Button></TableCell></TableRow>)}</TableBody></Table>}
    cards={items.map((item) => <Card key={item.id}><CardHeader><CardTitle>{item.name}</CardTitle><CardDescription>{item.description || "Belum ada deskripsi."}</CardDescription></CardHeader><CardContent className="flex flex-col gap-3"><StatusBadge status={item.status} /><p>{versionLabel(item)}</p><time className="text-sm text-muted-foreground" dateTime={item.updatedAt}>{new Date(item.updatedAt).toLocaleString("id-ID")}</time><Button variant="outline" render={<Link aria-label={`Buka ${item.name}`} href={href(item.id)} />}>Buka editor<ArrowRight aria-hidden="true" /></Button></CardContent></Card>)}
  />;
}
