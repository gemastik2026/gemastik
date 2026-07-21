import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import type { SandboxToolTrace } from "@/lib/sandbox/types";
import { sanitizeTrace } from "@/lib/mcp/sanitize";

export function ToolTrace({ trace }: { trace: SandboxToolTrace[] }) {
  if (!trace.length) {
    return <Empty><EmptyHeader><EmptyTitle>Tidak ada tool</EmptyTitle><EmptyDescription>Model tidak meminta pemanggilan tool pada run ini.</EmptyDescription></EmptyHeader></Empty>;
  }
  return <div className="flex flex-col gap-3">{trace.map((item, index) => <Card key={`${item.toolId ?? item.name}-${index}`} size="sm">
    <CardHeader>
      <CardTitle>{item.name}</CardTitle>
      <CardDescription>{item.reason ?? item.status ?? "Menunggu konfirmasi"}</CardDescription>
    </CardHeader>
    <CardContent className="flex flex-col gap-3">
      <Badge variant={item.decision === "denied" ? "destructive" : "secondary"}>{item.decision}</Badge>
      <div className="flex flex-col gap-1"><strong>Input tersanitasi</strong><pre aria-label={`Input tersanitasi ${item.name} ${index + 1}`} className="overflow-auto whitespace-pre-wrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" tabIndex={0}>{JSON.stringify(sanitizeTrace(item.input), null, 2)}</pre></div>
      {item.output !== undefined ? <div className="flex flex-col gap-1"><strong>Output tersanitasi</strong><pre aria-label={`Output tersanitasi ${item.name} ${index + 1}`} className="overflow-auto whitespace-pre-wrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" tabIndex={0}>{JSON.stringify(sanitizeTrace(item.output), null, 2)}</pre></div> : null}
    </CardContent>
  </Card>)}</div>;
}
