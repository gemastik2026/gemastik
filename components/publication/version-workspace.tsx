"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { CircleAlert } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { diffSnapshots } from "@/lib/publication/diff";
import type { PublishCheck, PublicationAgentSummary, PublicationState, PublishedVersion } from "@/lib/publication/types";
import { publicationBlockerHref, resolveVersionSelection } from "@/lib/publication/view-model";
import { PublishChecklist } from "./publish-checklist";
import { RollbackDialog } from "./rollback-dialog";
import { VersionDiff } from "./version-diff";

type VersionWorkspaceProps = {
  institutionSlug: string;
  state: PublicationState;
  agents: PublicationAgentSummary[];
  selectedAgentId: string;
  fromId?: string;
  toId?: string;
  onPublish: () => Promise<unknown>;
  onRollback: (versionId: string) => Promise<unknown>;
};

export function VersionWorkspace({
  institutionSlug,
  state,
  agents,
  selectedAgentId,
  fromId: rawFromId,
  toId: rawToId,
  onPublish,
  onRollback,
}: VersionWorkspaceProps) {
  const router = useRouter();
  const { from, to } = resolveVersionSelection(state.versions, { from: rawFromId, to: rawToId });
  const rows = from && to ? diffSnapshots(from.snapshot, to.snapshot) : [];
  const blockers = state.checks.filter((check) => !check.passed);

  return <div className="flex flex-col gap-6">
    <section aria-labelledby="agent-selector-heading">
      {agents.length > 1 ? <>
        <h2 id="agent-selector-heading" className="sr-only">Pilih agent</h2>
        <nav aria-label="Pilih agent" className="flex flex-wrap gap-2">
          {agents.map((agent) => <Button
            key={agent.id}
            variant={agent.id === selectedAgentId ? "secondary" : "outline"}
            render={<Link href={`/workspace/${institutionSlug}/versions?agentId=${agent.id}`} />}
          >
            {agent.name}
          </Button>)}
        </nav>
      </> : null}
    </section>

    {blockers.length > 0 ? <section aria-labelledby="blockers-heading" className="flex flex-col gap-3">
      <h2 id="blockers-heading" className="font-heading text-lg font-medium">Blokir publikasi</h2>
      <Alert role="status" aria-label="Publikasi diblokir" variant="destructive">
        <CircleAlert aria-hidden="true" />
        <AlertTitle>{blockers.length} pemeriksaan belum lulus</AlertTitle>
        <AlertDescription className="flex flex-col gap-2">
          {blockers.map((check) => <BlockerItem key={check.code} check={check} slug={institutionSlug} agentId={selectedAgentId} />)}
        </AlertDescription>
      </Alert>
    </section> : null}

    <Card>
      <CardHeader><CardTitle>{state.agent.name}</CardTitle><CardDescription>Draft lock version {state.agent.lockVersion}. Pemeriksaan selalu memakai status terbaru.</CardDescription></CardHeader>
      <CardContent><PublishChecklist agentName={state.agent.name} checks={state.checks} onPublish={onPublish} /></CardContent>
    </Card>

    {state.versions.length > 0 ? <section aria-labelledby="history-heading">
      <div className="mb-4">
        <h2 id="history-heading" className="font-heading text-lg font-medium">Riwayat versi</h2>
        <p className="text-sm text-muted-foreground">Snapshot bersifat immutable. Rollback hanya memindahkan versi aktif dan tidak menghapus versi yang lebih baru.</p>
      </div>
      <Tabs defaultValue="table" className="w-full">
        <TabsList>
          <TabsTrigger value="table">Tabel</TabsTrigger>
          <TabsTrigger value="cards">Kartu</TabsTrigger>
        </TabsList>
        <TabsContent value="table">
          <VersionHistoryTable versions={state.versions} activeVersionId={state.activeVersionId} onRollback={onRollback} />
        </TabsContent>
        <TabsContent value="cards">
          <VersionHistoryCards versions={state.versions} activeVersionId={state.activeVersionId} onRollback={onRollback} />
        </TabsContent>
      </Tabs>
    </section> : null}

    {state.versions.length >= 2 ? <section aria-labelledby="compare-heading" className="flex flex-col gap-4">
      <div>
        <h2 id="compare-heading" className="font-heading text-lg font-medium">Bandingkan versi</h2>
        <p className="text-sm text-muted-foreground">Pilih dua snapshot untuk melihat perubahan konfigurasi.</p>
      </div>
      <div className="flex flex-wrap gap-3">
        <select
          aria-label="Versi awal"
          className="flex h-9 w-48 rounded-lg border border-input bg-background px-3 py-1 text-sm shadow-sm transition-colors focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-1 focus-visible:outline-ring"
          value={from?.id ?? ""}
          onChange={(e) => {
            const params = new URLSearchParams(window.location.search);
            params.set("from", e.target.value);
            router.replace(`/workspace/${institutionSlug}/versions?${params.toString()}`);
          }}
        >
          {state.versions.map((v) => <option key={v.id} value={v.id}>Versi {v.number}</option>)}
        </select>
        <select
          aria-label="Versi akhir"
          className="flex h-9 w-48 rounded-lg border border-input bg-background px-3 py-1 text-sm shadow-sm transition-colors focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-1 focus-visible:outline-ring"
          value={to?.id ?? ""}
          onChange={(e) => {
            const params = new URLSearchParams(window.location.search);
            params.set("to", e.target.value);
            router.replace(`/workspace/${institutionSlug}/versions?${params.toString()}`);
          }}
        >
          {state.versions.map((v) => <option key={v.id} value={v.id}>Versi {v.number}</option>)}
        </select>
      </div>
      <VersionDiff rows={rows} />
    </section> : null}
  </div>;
}

function BlockerItem({ check, slug, agentId }: { check: PublishCheck; slug: string; agentId: string }) {
  const href = publicationBlockerHref(slug, agentId, check.code);
  return <Link href={href} className="underline underline-offset-2">{check.message}</Link>;
}

function VersionHistoryTable({ versions, activeVersionId, onRollback }: {
  versions: PublishedVersion[];
  activeVersionId: string | null;
  onRollback: (versionId: string) => Promise<unknown>;
}) {
  return <div className="overflow-hidden rounded-lg border">
    <table className="w-full">
      <thead>
        <tr className="border-b text-left text-sm font-medium text-muted-foreground">
          <th className="px-4 py-3">Versi</th>
          <th className="px-4 py-3">Publisher</th>
          <th className="px-4 py-3">Waktu</th>
          <th className="px-4 py-3">Status</th>
          <th className="px-4 py-3 text-right">Tindakan</th>
        </tr>
      </thead>
      <tbody>
        {versions.map((version) => <tr key={version.id} className="border-b text-sm last:border-0">
          <td className="px-4 py-3">Versi {version.number}</td>
          <td className="px-4 py-3">{version.publisherName}</td>
          <td className="px-4 py-3">
            <time dateTime={version.publishedAt}>
              {new Intl.DateTimeFormat("id-ID", { dateStyle: "medium", timeStyle: "short" }).format(new Date(version.publishedAt))}
            </time>
          </td>
          <td className="px-4 py-3">
            {version.active ? <Badge>Aktif</Badge> : <Badge variant="outline">Arsip</Badge>}
          </td>
          <td className="px-4 py-3 text-right">
            {version.active
              ? <span className="text-sm text-muted-foreground">Sedang aktif</span>
              : <RollbackDialog version={version} onRollback={onRollback} />}
          </td>
        </tr>)}
      </tbody>
    </table>
  </div>;
}

function VersionHistoryCards({ versions, activeVersionId, onRollback }: {
  versions: PublishedVersion[];
  activeVersionId: string | null;
  onRollback: (versionId: string) => Promise<unknown>;
}) {
  return <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
    {versions.map((version) => <Card key={version.id} className={version.active ? "ring-2 ring-primary" : ""}>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">Versi {version.number}{version.active ? <Badge>Aktif</Badge> : null}</CardTitle>
        <CardDescription>{version.publisherName}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-2">
        <time dateTime={version.publishedAt} className="text-sm text-muted-foreground">
          {new Intl.DateTimeFormat("id-ID", { dateStyle: "medium", timeStyle: "short" }).format(new Date(version.publishedAt))}
        </time>
        {!version.active ? <RollbackDialog version={version} onRollback={onRollback} /> : null}
      </CardContent>
    </Card>)}
  </div>;
}
