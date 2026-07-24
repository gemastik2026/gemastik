"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { scrapeConfigInputSchema } from "@/lib/web-scraping/schema";
import type { ScrapeConfigInput, ScrapeOperation } from "@/lib/web-scraping/types";

type AgentOption = { id: string; name: string };

const operations: { value: ScrapeOperation; label: string }[] = [
  { value: "scrape", label: "Scrape" },
  { value: "batch_scrape", label: "Batch Scrape" },
  { value: "map", label: "Map" },
  { value: "crawl", label: "Crawl" },
];

export function ConfigurationWizard({ agents, onSubmit }: {
  agents: AgentOption[];
  onSubmit: (input: ScrapeConfigInput) => Promise<{ ok: true }>;
}) {
  const [step, setStep] = useState(0);
  const [operation, setOperation] = useState<ScrapeOperation>("scrape");
  const [name, setName] = useState("");
  const [seedUrl, setSeedUrl] = useState("");
  const [seedUrls, setSeedUrls] = useState<string[]>([]);
  const [targetAgentId, setTargetAgentId] = useState("");
  const [maxPages, setMaxPages] = useState("");
  const [allowedDomains, setAllowedDomains] = useState<string[]>([]);
  const [error, setError] = useState("");

  function addSeedUrl() {
    const trimmed = seedUrl.trim();
    if (trimmed && !seedUrls.includes(trimmed)) {
      setSeedUrls([...seedUrls, trimmed]);
    }
    setSeedUrl("");
  }

  function extractDomain(url: string): string | null {
    try {
      const parsed = new URL(url);
      return parsed.hostname;
    } catch { return null; }
  }

  function withDomains(urls: string[]): string[] {
    const domains = urls.map(extractDomain).filter((d): d is string => d !== null);
    return [...new Set(domains)];
  }

  async function handleContinue() {
    setError("");

    const currentSeedUrls = seedUrl.trim() ? [...seedUrls, seedUrl.trim()] : seedUrls;
    const currentDomains = allowedDomains.length > 0 ? allowedDomains : withDomains(currentSeedUrls);

    const current: ScrapeConfigInput = {
      name,
      targetAgentId,
      operation,
      seedUrls: currentSeedUrls,
      allowedDomains: currentDomains,
      includePaths: [],
      excludePaths: [],
      maxPages: maxPages ? parseInt(maxPages, 10) : null,
      maxDepth: null,
      maxItems: null,
      maxDocumentBytes: 10_485_760,
      oldestContentDate: null,
      assetTypes: ["pdf"],
      noiseSelectors: [],
      candidateRetentionDays: 30,
      scheduleCron: null,
      timezone: "Asia/Jakarta",
      authenticationMode: "public",
    };
    if (seedUrl.trim()) {
      setSeedUrls(currentSeedUrls);
      setSeedUrl("");
    }
    if (allowedDomains.length === 0 && currentDomains.length > 0) {
      setAllowedDomains(currentDomains);
    }
    const result = scrapeConfigInputSchema.safeParse(current);
    if (!result.success) {
      const issues = result.error.issues;
      const boundsIssue = issues.find((i) => i.message === "A collection bound is required.");
      const domainIssue = issues.find((i) => i.path.some((p) => typeof p === "string" && p.includes("allowedDomains")));
      const first = boundsIssue ?? domainIssue ?? issues[0];
      setError(first?.message ?? "Validation failed");
      return;
    }
    setStep((s) => s + 1);
  }

  async function handleSubmit() {
    setError("");
    const currentDomains = allowedDomains.length > 0 ? allowedDomains : withDomains(seedUrls);
    const current: ScrapeConfigInput = {
      name,
      targetAgentId,
      operation,
      seedUrls,
      allowedDomains: currentDomains,
      includePaths: [],
      excludePaths: [],
      maxPages: maxPages ? parseInt(maxPages, 10) : null,
      maxDepth: null,
      maxItems: null,
      maxDocumentBytes: 10_485_760,
      oldestContentDate: null,
      assetTypes: ["pdf"],
      noiseSelectors: [],
      candidateRetentionDays: 30,
      scheduleCron: null,
      timezone: "Asia/Jakarta",
      authenticationMode: "public",
    };
    const result = scrapeConfigInputSchema.safeParse(current);
    if (!result.success) {
      setError(result.error.issues[0]?.message ?? "Validation failed");
      return;
    }
    await onSubmit(result.data);
  }

  return <div className="flex flex-col gap-6">
    <div className="flex items-center gap-2 text-sm text-muted-foreground">
      {["Basic", "Domain & Path", "Limits", "Review"].map((label, index) => (
        <span key={label} className={`flex items-center gap-1 ${index === step ? "font-semibold text-foreground" : ""}`}>
          {index > 0 && <span className="mx-1">→</span>}
          {label}
        </span>
      ))}
    </div>

    {step === 0 && <div className="flex flex-col gap-4">
      <div className="space-y-2">
        <Label>Operation</Label>
        <div className="flex flex-wrap gap-2">
          {operations.map((op) => (
            <button key={op.value} type="button"
              onClick={() => setOperation(op.value)}
              className={`rounded-lg border px-3 py-1.5 text-sm font-medium transition-colors ${
                operation === op.value
                  ? "border-primary bg-primary/10 text-foreground"
                  : "border-input text-muted-foreground hover:text-foreground"
              }`}
              aria-pressed={operation === op.value}
            >{op.label}</button>
          ))}
        </div>
      </div>
      <div className="space-y-2">
        <Label htmlFor="name">Name</Label>
        <Input id="name" value={name} onChange={(e) => setName(e.target.value)} />
      </div>
      <div className="space-y-2">
        <Label htmlFor="seed-url">Seed URL</Label>
        <div className="flex gap-2">
          <Input id="seed-url" value={seedUrl} onChange={(e) => setSeedUrl(e.target.value)} placeholder="https://" />
          <Button type="button" variant="outline" onClick={addSeedUrl}>Add</Button>
        </div>
        {seedUrls.length > 0 && <ul className="text-sm text-muted-foreground">{seedUrls.map((u) => <li key={u}>{u}</li>)}</ul>}
      </div>
      <div className="space-y-2">
        <Label>Target agent</Label>
        <div className="flex flex-wrap gap-2">
          {agents.map((a) => (
            <button key={a.id} type="button"
              onClick={() => setTargetAgentId(a.id)}
              className={`rounded-lg border px-3 py-1.5 text-sm font-medium transition-colors ${
                targetAgentId === a.id
                  ? "border-primary bg-primary/10 text-foreground"
                  : "border-input text-muted-foreground hover:text-foreground"
              }`}
              aria-pressed={targetAgentId === a.id}
            >{a.name}</button>
          ))}
        </div>
      </div>
      <div className="space-y-2">
        <Label htmlFor="max-pages">Maximum pages</Label>
        <Input id="max-pages" type="number" min={1} value={maxPages}
          onChange={(e) => setMaxPages(e.target.value)} />
      </div>
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      <div className="flex gap-2">
        <Button onClick={handleContinue}>Continue</Button>
      </div>
    </div>}

    {step === 1 && <div className="flex flex-col gap-4">
      <div className="space-y-2">
        <Label htmlFor="allowed-domains">Allowed domains</Label>
        <Input id="allowed-domains" placeholder="*.example.go.id" />
      </div>
      <div className="flex gap-2">
        <Button variant="outline" onClick={() => setStep((s) => s - 1)}>Back</Button>
        <Button onClick={() => setStep(3)}>Review</Button>
        <Button onClick={() => setStep((s) => s + 1)}>Continue</Button>
      </div>
    </div>}

    {step === 2 && <div className="flex flex-col gap-4">
      <p className="text-sm text-muted-foreground">Additional limits configuration.</p>
      <div className="flex gap-2">
        <Button variant="outline" onClick={() => setStep((s) => s - 1)}>Back</Button>
        <Button onClick={() => setStep((s) => s + 1)}>Continue</Button>
      </div>
    </div>}

    {step === 3 && <div className="flex flex-col gap-4">
      <h2 className="text-xl font-semibold">Review configuration</h2>
      <dl className="grid grid-cols-2 gap-2 text-sm">
        <dt>Operation</dt><dd>{operation}</dd>
        <dt>Name</dt><dd>{name}</dd>
        <dt>Seed URLs</dt><dd>{seedUrls.join(", ") || "—"}</dd>
        <dt>Target agent</dt><dd>{agents.find((a) => a.id === targetAgentId)?.name ?? targetAgentId}</dd>
        <dt>Max pages</dt><dd>{maxPages || "—"}</dd>
      </dl>
      <p className="text-sm text-muted-foreground">Public pages only</p>
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      <div className="flex gap-2">
        <Button variant="outline" onClick={() => setStep((s) => s - 1)}>Back</Button>
        <Button onClick={handleSubmit}>Create configuration</Button>
      </div>
    </div>}
  </div>;
}
