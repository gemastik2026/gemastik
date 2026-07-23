"use client";

import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { TestToolDialog, type TestToolInput } from "@/components/mcp/test-tool-dialog";
import type { McpCallResult } from "@/lib/mcp/types";
import type { McpConnectionDetail } from "@/lib/mcp/service";

export function ToolTable({ tools, skills, mappings, onTest }: {
  tools: McpConnectionDetail["tools"];
  skills: McpConnectionDetail["skills"];
  mappings: McpConnectionDetail["mappings"];
  onTest: (input: TestToolInput) => Promise<McpCallResult>;
}) {
  const mappingByPair = new Map(mappings.map((mapping) => [`${mapping.skillId}:${mapping.toolId}`, mapping]));
  return <Card>
    <CardHeader><CardTitle>Tool aktif</CardTitle><CardDescription>Schema ditampilkan sebagai JSON terformat dan selalu di-escape.</CardDescription></CardHeader>
    <CardContent><Table>
      <TableHeader><TableRow><TableHead>Tool</TableHead><TableHead>Schema input</TableHead><TableHead>Pemetaan & pengujian</TableHead></TableRow></TableHeader>
      <TableBody>{tools.map((tool) => <TableRow key={tool.id}>
        <TableCell className="align-top"><strong>{tool.name}</strong><p className="max-w-72 whitespace-normal text-muted-foreground">{tool.description || "Tanpa deskripsi"}</p><Badge variant="secondary">Revisi {tool.discoveryRevision}</Badge></TableCell>
        <TableCell className="align-top"><pre aria-label={`Schema input ${tool.name}`} className="max-h-80 max-w-xl overflow-auto whitespace-pre text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" tabIndex={0}>{JSON.stringify(tool.inputSchema, null, 2)}</pre></TableCell>
        <TableCell className="align-top"><div className="flex min-w-64 flex-col gap-2">
          {skills.map((skill) => {
            const mapping = mappingByPair.get(`${skill.id}:${tool.id}`);
            return <div className="flex flex-wrap items-center justify-between gap-2" key={skill.id}>
              <span>{skill.name} · {skill.agentName}</span>
              <TestToolDialog
                authorization={mapping && skill.active ? "allowed" : "denied"}
                mutation={mapping?.isMutation ?? false}
                onTest={onTest}
                skillId={skill.id}
                tool={{ id: tool.id, name: tool.name, inputSchema: tool.inputSchema }}
              />
            </div>;
          })}
          {!skills.length ? <span className="text-muted-foreground">Belum ada skill.</span> : null}
        </div></TableCell>
      </TableRow>)}</TableBody>
    </Table></CardContent>
  </Card>;
}
