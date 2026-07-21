"use client";

import { useState, useTransition } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import type { McpCallResult } from "@/lib/mcp/types";

export type TestToolInput = {
  skillId: string;
  toolId: string;
  input: unknown;
  confirmed: boolean;
};

const sensitiveKey = /authorization|cookie|password|token|secret|credential|file|document|raw|binary/i;
function safeDisplay(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(safeDisplay);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, entry]) => [
    key,
    sensitiveKey.test(key) ? "[REDACTED]" : safeDisplay(entry),
  ]));
}

export function TestToolDialog({ authorization, mutation, skillId, tool, onTest }: {
  authorization: "allowed" | "denied";
  mutation: boolean;
  skillId: string;
  tool: { id: string; name: string; inputSchema?: unknown };
  onTest: (input: TestToolInput) => Promise<McpCallResult>;
}) {
  const [json, setJson] = useState("{}");
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState("");
  const [dispatched, setDispatched] = useState(false);
  const [result, setResult] = useState<{ call: McpCallResult; input: unknown; latencyMs: number }>();
  const [pending, startTransition] = useTransition();

  function run() {
    let input: unknown;
    try {
      input = JSON.parse(json);
    } catch {
      setError("JSON tidak valid.");
      return;
    }
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      setError("Input JSON harus berupa objek.");
      return;
    }
    if (authorization === "denied" || (mutation && !confirmed) || dispatched) return;
    const payload: TestToolInput = {
      skillId,
      toolId: tool.id,
      input,
      confirmed,
    };
    const startedAt = performance.now();
    setError("");
    setDispatched(true);
    setJson(JSON.stringify(safeDisplay(input), null, 2));
    startTransition(async () => {
      try {
        const call = await onTest(payload);
        setResult({ call, input, latencyMs: Math.max(0, performance.now() - startedAt) });
      } catch {
        setError("Pengujian tool gagal sebelum hasil diterima.");
      }
    });
  }

  const visibleStatus = result?.call.status === "error" ? "failure" : result?.call.status;
  return <Dialog>
    <DialogTrigger render={<Button size="sm" variant="outline" />}>Uji {tool.name}</DialogTrigger>
    <DialogContent className="sm:max-w-2xl">
      <DialogHeader>
        <DialogTitle>Uji tool {tool.name}</DialogTitle>
        <DialogDescription>Jalankan tool dengan JSON yang akan divalidasi sebelum dikirim.</DialogDescription>
      </DialogHeader>
      <Badge variant={authorization === "denied" ? "destructive" : "secondary"}>{authorization === "allowed" ? "Diizinkan" : "Ditolak"}</Badge>
      <Field data-invalid={Boolean(error) || undefined}>
        <FieldLabel htmlFor={`tool-input-${tool.id}-${skillId}`}>Input JSON</FieldLabel>
        <Textarea id={`tool-input-${tool.id}-${skillId}`} rows={8} value={json} onChange={(event) => setJson(event.target.value)} aria-invalid={Boolean(error) || undefined} />
        {error ? <FieldError>{error}</FieldError> : null}
      </Field>
      {mutation ? <Field orientation="horizontal">
        <Checkbox id={`confirm-${tool.id}-${skillId}`} checked={confirmed} onCheckedChange={(checked) => setConfirmed(Boolean(checked))} />
        <FieldLabel htmlFor={`confirm-${tool.id}-${skillId}`}>Saya mengonfirmasi pemanggilan tool mutasi</FieldLabel>
      </Field> : null}
      {result ? <div className="flex flex-col gap-3" aria-live="polite">
        <strong>Status: {visibleStatus}</strong>
        <span>Latensi: {Number(result.latencyMs.toFixed(2))} ms</span>
        <section><h3>Input tersanitasi</h3><pre aria-label="Input tersanitasi" className="overflow-x-auto text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" tabIndex={0}>{JSON.stringify(safeDisplay(result.input), null, 2)}</pre></section>
        {result.call.result !== undefined ? <section><h3>Output tersanitasi</h3><pre aria-label="Output tersanitasi" className="overflow-x-auto text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" tabIndex={0}>{JSON.stringify(safeDisplay(result.call.result), null, 2)}</pre></section> : null}
        {result.call.error ? <p>{result.call.error}</p> : null}
        {result.call.verificationHint ? <p>{result.call.verificationHint}</p> : null}
      </div> : null}
      <DialogFooter>
        <Button type="button" onClick={run} disabled={authorization === "denied" || pending || dispatched || (mutation && !confirmed)}>
          {pending ? <Spinner data-icon="inline-start" /> : null}
          {pending ? "Menjalankan…" : "Jalankan pengujian"}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
