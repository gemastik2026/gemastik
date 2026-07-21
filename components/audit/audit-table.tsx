"use client";

import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { AuditListItem } from "@/lib/audit/service";

function Result({ value }: { value: string }) {
  return <Badge variant={value === "success" ? "default" : "destructive"}>{value === "success" ? "Berhasil" : "Gagal"}</Badge>;
}

function Metadata({ event }: { event: AuditListItem }) {
  return <Sheet><SheetTrigger render={<Button variant="outline" size="sm" />}>Lihat metadata {event.action}</SheetTrigger><SheetContent><SheetHeader><SheetTitle>Metadata audit</SheetTitle><SheetDescription>Detail metadata yang telah disanitasi untuk aktivitas {event.action}.</SheetDescription></SheetHeader><pre aria-label={`Metadata audit ${event.action}`} className="m-4 overflow-auto rounded-lg bg-muted p-4 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" tabIndex={0}>{JSON.stringify(event.metadata, null, 2)}</pre></SheetContent></Sheet>;
}

export function AuditTable({ events }: { events: AuditListItem[] }) {
  return <>
    <div className="hidden md:block"><Table aria-label="Audit aktivitas"><TableHeader><TableRow><TableHead scope="col">Waktu</TableHead><TableHead scope="col">Aktor</TableHead><TableHead scope="col">Aksi</TableHead><TableHead scope="col">Objek</TableHead><TableHead scope="col">Hasil</TableHead><TableHead scope="col">Detail</TableHead></TableRow></TableHeader><TableBody>{events.map((event) => <TableRow key={event.id}><TableCell>{new Date(event.createdAt).toLocaleString("id-ID")}</TableCell><TableCell>{event.actorName ?? event.actorEmail}<span className="block text-muted-foreground">{event.actorEmail}</span></TableCell><TableCell>{event.action}</TableCell><TableCell>{event.objectType} · {event.objectId}</TableCell><TableCell><Result value={event.result} /></TableCell><TableCell><Metadata event={event} /></TableCell></TableRow>)}</TableBody></Table></div>
    <div className="flex flex-col gap-3 md:hidden" aria-label="Audit aktivitas mobile">{events.map((event) => <Card key={event.id}><CardHeader><CardTitle>{event.action}</CardTitle><CardDescription>{new Date(event.createdAt).toLocaleString("id-ID")}</CardDescription></CardHeader><CardContent className="flex flex-col gap-3"><p>{event.actorName ?? event.actorEmail}</p><p>{event.objectType} · {event.objectId}</p><Result value={event.result} /><Metadata event={event} /></CardContent></Card>)}</div>
  </>;
}
