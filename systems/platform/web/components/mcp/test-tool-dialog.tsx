"use client";

import { useState, useTransition } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import type { McpCallResult } from "@/lib/mcp/types";
import { recordOf } from "@/lib/validation";
import { t } from "@/lib/i18n";

export type TestToolInput = {
  connectionId: string;
  toolId: string;
  input: unknown;
};

export type ToolTestOutcome = { ok: true; call: McpCallResult } | { ok: false; message: string };

const sensitiveKey =
  /authorization|cookie|password|token|secret|credential|file|document|raw|binary/i;
function safeDisplay(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(safeDisplay);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(recordOf(value)).map(([key, entry]) => [
      key,
      sensitiveKey.test(key) ? "[REDACTED]" : safeDisplay(entry),
    ]),
  );
}

export function TestToolDialog({
  tool,
  connectionId,
  active = true,
  onTest,
}: {
  tool: { id: string; name: string; inputSchema?: unknown };
  connectionId: string;
  active?: boolean | undefined;
  onTest: (input: TestToolInput) => Promise<ToolTestOutcome>;
}) {
  const [json, setJson] = useState("{}");
  const [error, setError] = useState("");
  const [dispatched, setDispatched] = useState(false);
  const [result, setResult] = useState<{
    call: McpCallResult;
    input: unknown;
    latencyMs: number;
  }>();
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
    if (dispatched) return;
    const payload: TestToolInput = {
      connectionId,
      toolId: tool.id,
      input,
    };
    const startedAt = performance.now();
    setError("");
    setDispatched(true);
    setJson(JSON.stringify(safeDisplay(input), null, 2));
    startTransition(async () => {
      try {
        const outcome = await onTest(payload);
        if (!outcome.ok) {
          setError(outcome.message);
          return;
        }
        setResult({
          call: outcome.call,
          input,
          latencyMs: Math.max(0, performance.now() - startedAt),
        });
      } catch {
        setError("Pengujian tool gagal sebelum hasil diterima.");
      }
    });
  }

  const visibleStatus = result?.call.status === "error" ? "failure" : result?.call.status;
  return (
    <Dialog>
      <DialogTrigger
        render={
          <Button
            size="sm"
            variant="outline"
            disabled={!active}
            title={active ? undefined : "Aktifkan tool ini untuk menguji."}
          />
        }
      >
        {t("ui.uji.11eaf13d")}
        {tool.name}
      </DialogTrigger>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            {t("ui.uji-tool.97459ba3")}
            {tool.name}
          </DialogTitle>
          <DialogDescription>{t("ui.jalankan-tool-dengan-json-yang-a.7f46c5fb")}</DialogDescription>
        </DialogHeader>
        <Badge variant={active ? "secondary" : "outline"}>
          {active ? "Diizinkan" : "Nonaktif"}
        </Badge>
        <Field data-invalid={Boolean(error) || undefined}>
          <FieldLabel htmlFor={`tool-input-${tool.id}`}>{t("ui.input-json.cd877d83")}</FieldLabel>
          <Textarea
            id={`tool-input-${tool.id}`}
            rows={8}
            value={json}
            onChange={(event) => {
              setJson(event.target.value);
            }}
            aria-invalid={Boolean(error) || undefined}
          />
          {error ? <FieldError>{error}</FieldError> : null}
        </Field>
        {result ? (
          <div className="flex flex-col gap-3" aria-live="polite">
            <strong>
              {t("ui.status.f8c824ee")}
              {visibleStatus}
            </strong>
            <span>
              {t("ui.latensi.7c4ae657")}
              {Number(result.latencyMs.toFixed(2))} ms
            </span>
            <section>
              <h3>{t("ui.input-tersanitasi.73711744")}</h3>
              <pre
                aria-label="Input tersanitasi"
                className="overflow-x-auto text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                tabIndex={0}
              >
                {JSON.stringify(safeDisplay(result.input), null, 2)}
              </pre>
            </section>
            {result.call.result !== undefined ? (
              <section>
                <h3>{t("ui.output-tersanitasi.bfcaeb68")}</h3>
                <pre
                  aria-label="Output tersanitasi"
                  className="overflow-x-auto text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  tabIndex={0}
                >
                  {JSON.stringify(safeDisplay(result.call.result), null, 2)}
                </pre>
              </section>
            ) : null}
            {result.call.error ? <p>{result.call.error}</p> : null}
            {result.call.verificationHint ? <p>{result.call.verificationHint}</p> : null}
          </div>
        ) : null}
        <DialogFooter>
          <Button type="button" onClick={run} disabled={pending || dispatched}>
            {pending ? <Spinner data-icon="inline-start" /> : null}
            {pending ? "Menjalankan…" : "Jalankan pengujian"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
