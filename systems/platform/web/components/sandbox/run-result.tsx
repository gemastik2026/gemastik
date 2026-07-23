import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { SandboxRunResult } from "@/lib/sandbox/types";
import { RetrievalTrace } from "./retrieval-trace";
import { ToolTrace } from "./tool-trace";

function ResultSummary({ result }: { result: SandboxRunResult }) {
  return <div className="flex flex-col gap-4">
    {result.error ? <Alert variant="destructive"><AlertTitle>{result.error.subsystem.toUpperCase()}: {result.error.code}</AlertTitle><AlertDescription>{result.error.message}</AlertDescription></Alert> : null}
    <Card>
      <CardHeader>
        <h2 className="font-heading text-base leading-snug font-medium">Jawaban agent</h2>
        <CardDescription className="flex items-center gap-2"><Badge variant="outline">{result.status}</Badge><Badge variant="secondary">{result.latencyMs} ms</Badge></CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <p className="whitespace-pre-wrap">{result.response || "Tidak ada jawaban yang dihasilkan."}</p>
        {result.citations.length ? <div className="flex flex-col gap-2"><strong>Sitasi</strong>{result.citations.map((citation) => <Card key={`${citation.sourceId}-${JSON.stringify(citation.location)}`} size="sm"><CardHeader><CardTitle>{citation.title}</CardTitle><CardDescription>{JSON.stringify(citation.location)}</CardDescription></CardHeader></Card>)}</div> : null}
      </CardContent>
    </Card>
  </div>;
}

function AssertionChecks({ result }: { result: SandboxRunResult }) {
  if (!result.assertions) return <Empty><EmptyHeader><EmptyTitle>Tidak ada checks</EmptyTitle><EmptyDescription>Run ad hoc tidak memiliki assertion skenario tersimpan.</EmptyDescription></EmptyHeader></Empty>;
  return <div className="flex flex-col gap-3">{result.assertions.checks.map((check) => <Card key={check.name} size="sm"><CardHeader><CardTitle>{check.name}</CardTitle><CardDescription>{check.message}</CardDescription></CardHeader><CardContent><Badge variant={check.passed ? "secondary" : "destructive"}>{check.passed ? "Lulus" : "Gagal"}</Badge></CardContent></Card>)}</div>;
}

export function RunResult({ result }: { result: SandboxRunResult }) {
  return <Tabs defaultValue="result">
    <TabsList>
      <TabsTrigger value="result">Hasil</TabsTrigger>
      <TabsTrigger value="knowledge">Knowledge</TabsTrigger>
      <TabsTrigger value="tools">Tools</TabsTrigger>
      <TabsTrigger value="checks">Checks</TabsTrigger>
    </TabsList>
    <TabsContent value="result"><ResultSummary result={result} /></TabsContent>
    <TabsContent value="knowledge"><RetrievalTrace trace={result.retrievalTrace} /></TabsContent>
    <TabsContent value="tools"><ToolTrace trace={result.toolTrace} /></TabsContent>
    <TabsContent value="checks"><AssertionChecks result={result} /></TabsContent>
  </Tabs>;
}
