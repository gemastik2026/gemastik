import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import type { SandboxRetrievalTrace } from "@/lib/sandbox/types";

export function RetrievalTrace({ trace }: { trace: SandboxRetrievalTrace[] }) {
  if (!trace.length) {
    return <Empty><EmptyHeader><EmptyTitle>Tidak ada evidence</EmptyTitle><EmptyDescription>Run ini tidak menerima chunk knowledge yang lolos cakupan dan ambang similarity.</EmptyDescription></EmptyHeader></Empty>;
  }
  return <div className="flex flex-col gap-3">{trace.map((chunk) => <Card key={chunk.chunkId} size="sm">
    <CardHeader>
      <CardTitle>{chunk.title}</CardTitle>
      <CardDescription>{JSON.stringify(chunk.location)}</CardDescription>
    </CardHeader>
    <CardContent className="flex flex-col gap-3">
      <Badge variant="secondary">{(chunk.similarity * 100).toFixed(1)}%</Badge>
      <p className="whitespace-pre-wrap">{chunk.content}</p>
    </CardContent>
  </Card>)}</div>;
}
