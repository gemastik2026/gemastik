"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import type { SandboxSelection } from "@/lib/sandbox/view-model";
import { sandboxSelectionHref } from "@/lib/sandbox/view-model";
import type { ConfirmSandboxMutationActionInput, RunSandboxActionInput } from "@/app/(management)/workspace/[institutionSlug]/sandbox/actions";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldDescription, FieldGroup, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { SandboxRunResult, SandboxTarget } from "@/lib/sandbox/types";
import { RunResult } from "./run-result";

export type SandboxAgentOption = {
  id: string;
  name: string;
  activeVersionId: string | null;
  scenarios: Array<{ id: string; name: string; input: string }>;
  activeVersionScenarios: Array<{ id: string; name: string; input: string }>;
};

type SandboxConsoleProps = {
  agents: SandboxAgentOption[];
  initialSelection: SandboxSelection;
  onRun(input: RunSandboxActionInput): Promise<SandboxRunResult>;
  onConfirm(input: ConfirmSandboxMutationActionInput): Promise<SandboxRunResult>;
};

function useSandboxSlug(): string {
  const params = useSearchParams();
  const pathname = typeof window !== "undefined" ? window.location.pathname : "";
  const match = pathname.match(/\/workspace\/([^/]+)\/sandbox/);
  return match?.[1] ?? "";
}

export function SandboxConsole({ agents, initialSelection, onRun, onConfirm }: SandboxConsoleProps) {
  const router = useRouter();
  const slug = useSandboxSlug();
  const [agentId, setAgentId] = useState(initialSelection.agentId || agents[0]?.id || "");
  const [target, setTarget] = useState<SandboxTarget>(initialSelection.target as SandboxTarget);
  const [scenarioId, setScenarioId] = useState(initialSelection.scenarioId ?? "adhoc");
  const [input, setInput] = useState("");
  const [result, setResult] = useState<SandboxRunResult | null>(null);
  const [error, setError] = useState("");
  const [confirmationOpen, setConfirmationOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const runButtonRef = useRef<HTMLButtonElement>(null);
  const selectedAgent = agents.find((agent) => agent.id === agentId) ?? agents[0];
  const availableScenarios = target === "active_version" ? selectedAgent?.activeVersionScenarios : selectedAgent?.scenarios;
  const scenarioItems = [{ value: "adhoc", label: "Ad hoc" }, ...(availableScenarios?.map((scenario) => ({ value: scenario.id, label: scenario.name })) ?? [])];
  const agentItems = agents.map((agent) => ({ value: agent.id, label: agent.name }));

  function syncUrl(sel: { agentId: string; target: string; scenarioId?: string }) {
    if (!slug) return;
    const href = sandboxSelectionHref(slug, { agentId: sel.agentId, target: sel.target as SandboxSelection["target"], scenarioId: sel.scenarioId });
    router.replace(href, { scroll: false });
  }

  function restoreRunFocus() {
    requestAnimationFrame(() => runButtonRef.current?.focus());
  }

  function submit() {
    if (!selectedAgent || !input.trim()) {
      setError("Pilih agent dan isi pertanyaan atau instruksi.");
      return;
    }
    setError("");
    startTransition(async () => {
      try {
        const next = await onRun({
          agentId: selectedAgent.id,
          target,
          versionId: target === "active_version" ? selectedAgent.activeVersionId ?? undefined : undefined,
          scenarioId: scenarioId === "adhoc" ? undefined : scenarioId,
          input,
        });
        setResult(next);
        if (next.status === "confirmation_required") setConfirmationOpen(true);
      } catch {
        setError("Sandbox tidak dapat dijalankan.");
      }
    });
  }

  function confirm() {
    if (!result || result.status !== "confirmation_required") return;
    setConfirmationOpen(false);
    startTransition(async () => {
      try {
        const next = await onConfirm({ runId: result.runId, idempotencyKey: crypto.randomUUID() });
        setResult(next);
      } catch {
        setError("Konfirmasi mutasi tidak dapat diselesaikan. Periksa trace sebelum mencoba tindakan lain.");
      } finally {
        restoreRunFocus();
      }
    });
  }

  function handleAgentChange(value: string | null) {
    if (!value) return;
    setAgentId(value);
    setTarget("draft");
    setScenarioId("adhoc");
    setInput("");
    setResult(null);
    syncUrl({ agentId: value, target: "draft" });
  }

  function handleTargetChange(values: string[]) {
    const value = values[0] as SandboxTarget | undefined;
    if (!value || value === target) return;
    setTarget(value);
    setScenarioId("adhoc");
    setInput("");
    setResult(null);
    syncUrl({ agentId, target: value });
  }

  function handleScenarioChange(value: string | null) {
    if (!value) return;
    setScenarioId(value);
    const scenario = availableScenarios?.find((item) => item.id === value);
    if (scenario) setInput(scenario.input);
    syncUrl({ agentId, target, scenarioId: value === "adhoc" ? undefined : value });
  }

  return <div className="flex flex-col gap-6 lg:grid lg:grid-cols-2 lg:items-start">
    <div className="flex flex-col gap-6">
      <Card>
        <CardHeader><CardTitle>Konfigurasi run</CardTitle><CardDescription>Uji draf terbaru atau snapshot versi aktif dengan jejak evidence dan tool yang tersanitasi.</CardDescription></CardHeader>
        <CardContent>
          <FieldGroup>
            <Field><FieldLabel htmlFor="sandbox-agent">Agent</FieldLabel><Select items={agentItems} value={agentId} onValueChange={handleAgentChange}><SelectTrigger id="sandbox-agent" aria-label="Agent"><SelectValue /></SelectTrigger><SelectContent><SelectGroup>{agentItems.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectGroup></SelectContent></Select></Field>
            <FieldSet><FieldLegend variant="label">Target</FieldLegend><ToggleGroup value={[target]} onValueChange={handleTargetChange} variant="outline" spacing={0} aria-label="Target sandbox"><ToggleGroupItem value="draft" aria-label="Draft">Draft</ToggleGroupItem><ToggleGroupItem value="active_version" aria-label="Versi aktif" disabled={!selectedAgent?.activeVersionId}>Versi aktif</ToggleGroupItem></ToggleGroup><FieldDescription>Versi aktif menggunakan snapshot immutable yang sedang dipublikasikan.</FieldDescription></FieldSet>
            <Field><FieldLabel>Skenario tersimpan</FieldLabel><Select items={scenarioItems} value={scenarioId} onValueChange={handleScenarioChange}><SelectTrigger aria-label="Skenario tersimpan"><SelectValue /></SelectTrigger><SelectContent><SelectGroup>{scenarioItems.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectGroup></SelectContent></Select></Field>
            <Field data-invalid={Boolean(error)}><FieldLabel htmlFor="sandbox-input">Pertanyaan atau instruksi</FieldLabel><Textarea id="sandbox-input" rows={6} value={input} onChange={(event) => setInput(event.target.value)} aria-invalid={Boolean(error)} /><FieldDescription>Maksimum 8.000 karakter. Evidence dan output tool diperlakukan sebagai konteks tidak tepercaya.</FieldDescription></Field>
            {error ? <Alert variant="destructive"><AlertTitle>Sandbox gagal</AlertTitle><AlertDescription>{error}</AlertDescription></Alert> : null}
            <Button ref={runButtonRef} type="button" onClick={submit} disabled={pending || !agents.length}>{pending ? "Menjalankan…" : "Jalankan sandbox"}</Button>
          </FieldGroup>
        </CardContent>
      </Card>
    </div>

    <div className="flex flex-col gap-6">
      {pending ? <div className="flex flex-col gap-3" role="status" aria-label="Memuat hasil" aria-live="polite"><Skeleton className="h-8 w-full" /><Skeleton className="h-40 w-full" /></div> : result ? <div className="flex flex-col gap-4">{result.status === "confirmation_required" ? <Button type="button" variant="outline" onClick={() => setConfirmationOpen(true)}>Konfirmasi mutasi</Button> : null}<RunResult result={result} /></div> : null}
    </div>

    <AlertDialog open={confirmationOpen} onOpenChange={(open) => { setConfirmationOpen(open); if (!open) restoreRunFocus(); }}>
      <AlertDialogContent>
        <AlertDialogHeader><AlertDialogTitle>Konfirmasi mutasi</AlertDialogTitle><AlertDialogDescription>Tool ini dapat mengubah sistem eksternal. Penggunaan dikunci dengan idempotensi; timeout akan tetap berstatus unknown.</AlertDialogDescription></AlertDialogHeader>
        <AlertDialogFooter><AlertDialogCancel onClick={restoreRunFocus}>Batalkan</AlertDialogCancel><AlertDialogAction onClick={confirm} disabled={pending}>Konfirmasi mutasi</AlertDialogAction></AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </div>;
}
