"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Spinner } from "@/components/ui/spinner";
import {
  Field,
  FieldError,
  FieldLabel,
  FieldDescription,
  FieldSet,
  FieldLegend,
} from "@/components/ui/field";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { MultiValueField } from "./multi-value-field";
import {
  SCRAPE_OPERATION_UI,
  createDefaultScrapeConfig,
  normalizeScrapeOperation,
  validateScrapeWizardStep,
} from "@/lib/web-scraping/wizard";
import type { ScrapeConfigInput, ScrapeOperation } from "@/lib/web-scraping/types";
import type { WizardStep, ScrapeWizardErrors } from "@/lib/web-scraping/wizard";
import type { ManagementActionResult } from "@/lib/management/action-result";

const STEPS = ["Basic", "Scope", "Limits", "Review"];

function operationLabel(op: ScrapeOperation): string {
  return SCRAPE_OPERATION_UI[op].label;
}

export function ConfigurationWizard({ configurationsHref, onSubmit }: {
  configurationsHref: string;
  onSubmit: (input: ScrapeConfigInput) => Promise<ManagementActionResult<{ id: string }>>;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [step, setStep] = useState<WizardStep>(0);
  const [input, setInput] = useState<ScrapeConfigInput>(createDefaultScrapeConfig());
  const [errors, setErrors] = useState<ScrapeWizardErrors>({});
  const [submitError, setSubmitError] = useState("");

  function update(fields: Partial<ScrapeConfigInput>) {
    setInput((prev) => ({ ...prev, ...fields }));
  }

  function adjustOperation(values: string[]) {
    const next = values.find(Boolean) as ScrapeOperation | undefined;
    if (!next || next === input.operation) return;
    setInput(normalizeScrapeOperation(input, next));
  }

  function extractDomains(urls: string[]): string[] {
    const domains: string[] = [];
    for (const url of urls) {
      try { domains.push(new URL(url).hostname); } catch { /* skip */ }
    }
    return [...new Set(domains)];
  }

  function handleContinue() {
    const withDomains = step === 0 && input.allowedDomains.length === 0
      ? { ...input, allowedDomains: extractDomains(input.seedUrls) }
      : input;
    const errs = validateScrapeWizardStep(withDomains, step);
    setErrors(errs);
    if (Object.keys(errs).length > 0) return;
    if (withDomains !== input) setInput(withDomains);
    setStep((step + 1) as WizardStep);
  }

  const operationsList = Object.entries(SCRAPE_OPERATION_UI) as [ScrapeOperation, typeof SCRAPE_OPERATION_UI[ScrapeOperation]][];

  return <div className="flex flex-col gap-6">
    <div className="flex items-center gap-2 text-sm text-muted-foreground">
      {STEPS.map((label, index) => (
        <span key={label} className={`flex items-center gap-1 ${index === step ? "font-semibold text-foreground" : ""}`}>
          {index > 0 && <span className="mx-1">→</span>}
          {label}
        </span>
      ))}
    </div>

    {step === 0 && <div className="flex flex-col gap-4">
      <FieldSet>
        <FieldLegend>Operation</FieldLegend>
        <ToggleGroup
          role="radio"
          value={[input.operation]}
          onValueChange={adjustOperation}
        >
          {operationsList.map(([value, ui]) => (
            <ToggleGroupItem key={value} value={value} aria-label={ui.label}>
              {ui.label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </FieldSet>
      <Field data-invalid={Boolean(errors.name)}>
        <FieldLabel htmlFor="name">Name</FieldLabel>
        <Input id="name" value={input.name} onChange={(e) => update({ name: e.target.value })} />
        <FieldError errors={errors.name?.map((message) => ({ message }))} />
      </Field>
      {input.operation === "batch_scrape" ? (
        <MultiValueField
          id="seed-urls"
          label="Explicit URLs"
          addLabel="Add"
          placeholder="https://"
          items={input.seedUrls}
          errors={errors.seedUrls}
          onChange={(seedUrls) => update({ seedUrls })}
        />
      ) : (
        <Field data-invalid={Boolean(errors.seedUrls)}>
          <FieldLabel htmlFor="seed-url">Seed URL</FieldLabel>
          <div className="flex gap-2">
            <Input
              id="seed-url"
              placeholder="https://"
              value={input.seedUrls[0] ?? ""}
              onChange={(e) => update({ seedUrls: [e.target.value] })}
            />
          </div>
          <FieldError errors={errors.seedUrls?.map((message) => ({ message }))} />
        </Field>
      )}
      <div className="flex gap-2">
        <Button onClick={handleContinue}>Continue</Button>
      </div>
    </div>}

    {step === 1 && <div className="flex flex-col gap-4">
      <MultiValueField
        id="allowed-domains"
        label="Allowed domains"
        addLabel="Add"
        placeholder="*.example.go.id"
        items={input.allowedDomains}
        errors={errors.allowedDomains}
        onChange={(allowedDomains) => update({ allowedDomains })}
      />
      <MultiValueField
        id="include-paths"
        label="Include paths"
        addLabel="Add"
        placeholder="/path-prefix"
        items={input.includePaths}
        errors={errors.includePaths}
        onChange={(includePaths) => update({ includePaths })}
      />
      <MultiValueField
        id="exclude-paths"
        label="Exclude paths"
        addLabel="Add"
        placeholder="/path-prefix"
        items={input.excludePaths}
        errors={errors.excludePaths}
        onChange={(excludePaths) => update({ excludePaths })}
      />
      <Field>
        <FieldLabel htmlFor="public-only">Public pages only</FieldLabel>
        <FieldDescription>Only publicly accessible pages without authentication</FieldDescription>
        <Switch id="public-only" checked disabled />
      </Field>
      <div className="flex gap-2">
        <Button variant="outline" onClick={() => setStep(0)}>Back</Button>
        <Button onClick={handleContinue}>Continue</Button>
      </div>
    </div>}

    {step === 2 && <div className="flex flex-col gap-4">
      {["scrape", "batch_scrape", "crawl"].includes(input.operation) && <div className="flex flex-col gap-4">
        <FieldSet>
          <FieldLegend>Asset types</FieldLegend>
          <ToggleGroup
            aria-label="Asset types"
            value={input.assetTypes}
            onValueChange={(assetTypes) => update({ assetTypes: assetTypes as typeof input.assetTypes })}
          >
            {(["pdf", "png", "jpeg", "webp", "docx", "xlsx", "pptx"] as const).map((type) => (
              <ToggleGroupItem key={type} value={type}>{type.toUpperCase()}</ToggleGroupItem>
            ))}
          </ToggleGroup>
        </FieldSet>
        <Field data-invalid={Boolean(errors.maxDocumentBytes)}>
          <FieldLabel htmlFor="max-document-bytes">Maximum document size</FieldLabel>
          <Input
            id="max-document-bytes"
            type="number"
            min={1}
            value={input.maxDocumentBytes}
            onChange={(e) => update({ maxDocumentBytes: Number(e.target.value) })}
          />
          <FieldError errors={errors.maxDocumentBytes?.map((message) => ({ message }))} />
        </Field>
        <MultiValueField
          id="noise-selectors"
          label="Noise selectors"
          addLabel="Add"
          placeholder="nav, .sidebar"
          items={input.noiseSelectors}
          errors={errors.noiseSelectors}
          onChange={(noiseSelectors) => update({ noiseSelectors })}
        />
      </div>}
      <Field data-invalid={Boolean(errors.candidateRetentionDays)}>
        <FieldLabel htmlFor="candidate-retention">Candidate retention</FieldLabel>
        <Input
          id="candidate-retention"
          type="number"
          min={1}
          max={365}
          value={input.candidateRetentionDays}
          onChange={(e) => update({ candidateRetentionDays: Number(e.target.value) })}
        />
        <FieldError errors={errors.candidateRetentionDays?.map((message) => ({ message }))} />
      </Field>
      {input.operation === "batch_scrape" && <Field data-invalid={Boolean(errors.maxItems)}>
        <FieldLabel htmlFor="max-items">Maximum items</FieldLabel>
        <Input
          id="max-items"
          type="number"
          min={1}
          value={input.maxItems ?? ""}
          onChange={(e) => update({ maxItems: e.target.value === "" ? null : Number(e.target.value) })}
        />
        <FieldError errors={errors.maxItems?.map((message) => ({ message }))} />
      </Field>}
      {["map", "crawl"].includes(input.operation) && <div className="flex flex-col gap-4">
        <Field data-invalid={Boolean(errors.maxPages)}>
          <FieldLabel htmlFor="max-pages">Maximum pages</FieldLabel>
          <Input
            id="max-pages"
            type="number"
            min={1}
            value={input.maxPages ?? ""}
            onChange={(e) => update({ maxPages: e.target.value === "" ? null : Number(e.target.value) })}
          />
          <FieldError errors={errors.maxPages?.map((message) => ({ message }))} />
        </Field>
        <Field data-invalid={Boolean(errors.maxDepth)}>
          <FieldLabel htmlFor="max-depth">Maximum depth</FieldLabel>
          <Input
            id="max-depth"
            type="number"
            min={1}
            value={input.maxDepth ?? ""}
            onChange={(e) => update({ maxDepth: e.target.value === "" ? null : Number(e.target.value) })}
          />
          <FieldError errors={errors.maxDepth?.map((message) => ({ message }))} />
        </Field>
        <Field data-invalid={Boolean(errors.oldestContentDate)}>
          <FieldLabel htmlFor="oldest-content-date">Oldest content date</FieldLabel>
          <Input
            id="oldest-content-date"
            type="date"
            value={input.oldestContentDate ?? ""}
            onChange={(e) => update({ oldestContentDate: e.target.value || null })}
          />
          <FieldError errors={errors.oldestContentDate?.map((message) => ({ message }))} />
        </Field>
      </div>}
      {input.operation === "crawl" && <div className="flex flex-col gap-4">
        <Field data-invalid={Boolean(errors.scheduleCron)}>
          <FieldLabel htmlFor="schedule-cron">Schedule</FieldLabel>
          <Input
            id="schedule-cron"
            placeholder="0 8 * * *"
            value={input.scheduleCron ?? ""}
            onChange={(e) => update({ scheduleCron: e.target.value || null })}
          />
          <FieldError errors={errors.scheduleCron?.map((message) => ({ message }))} />
        </Field>
        <Field data-invalid={Boolean(errors.timezone)}>
          <FieldLabel htmlFor="timezone">Timezone</FieldLabel>
          <Input
            id="timezone"
            value={input.timezone}
            onChange={(e) => update({ timezone: e.target.value })}
          />
          <FieldError errors={errors.timezone?.map((message) => ({ message }))} />
        </Field>
      </div>}
      <div className="flex gap-2">
        <Button variant="outline" onClick={() => setStep(1)}>Back</Button>
        <Button onClick={handleContinue}>Continue</Button>
      </div>
    </div>}

    {step === 3 && <div className="flex flex-col gap-4">
      <h2 className="text-xl font-semibold">Review configuration</h2>
      <dl className="grid grid-cols-2 gap-2 text-sm">
        <dt>Operation</dt><dd>{operationLabel(input.operation)}</dd>
        <dt>Name</dt><dd>{input.name || "—"}</dd>
        <dt>Seed URLs</dt><dd>{input.seedUrls.join(", ") || "—"}</dd>
        <dt>Allowed domains</dt><dd>{input.allowedDomains.join(", ") || "—"}</dd>
        <dt>Include paths</dt><dd>{input.includePaths.join(", ") || "—"}</dd>
        <dt>Exclude paths</dt><dd>{input.excludePaths.join(", ") || "—"}</dd>
        {input.maxPages != null && <><dt>Max pages</dt><dd>{input.maxPages}</dd></>}
        {input.maxDepth != null && <><dt>Max depth</dt><dd>{input.maxDepth}</dd></>}
        {input.maxItems != null && <><dt>Max items</dt><dd>{input.maxItems}</dd></>}
        <dt>Max document size</dt><dd>{input.maxDocumentBytes.toLocaleString()} bytes</dd>
        {input.oldestContentDate && <><dt>Oldest content date</dt><dd>{input.oldestContentDate}</dd></>}
        <dt>Asset types</dt><dd>{input.assetTypes.map((t) => t.toUpperCase()).join(", ") || "None"}</dd>
        {input.noiseSelectors.length > 0 && <><dt>Noise selectors</dt><dd>{input.noiseSelectors.join(", ")}</dd></>}
        <dt>Candidate retention</dt><dd>{input.candidateRetentionDays} days</dd>
        {input.scheduleCron && <><dt>Schedule</dt><dd>{input.scheduleCron}</dd></>}
        <dt>Timezone</dt><dd>{input.timezone}</dd>
      </dl>
      <p className="text-sm text-muted-foreground">Public pages only</p>
      {submitError ? <p role="alert" className="text-sm text-destructive">{submitError}</p> : null}
      <div className="flex gap-2">
        <Button variant="outline" onClick={() => setStep(2)}>Back</Button>
        <Button onClick={async () => {
          setSubmitError("");
          const result = await onSubmit(input);
          if (result.status !== "success") {
            setSubmitError(result.message);
            return;
          }
          startTransition(() => router.push(configurationsHref));
        }} disabled={isPending}>
          {isPending ? <><Spinner /> Creating…</> : "Create configuration"}
        </Button>
      </div>
    </div>}
  </div>;
}
