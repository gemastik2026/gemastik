"use client";

import { useTransition } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { TestToolDialog, type TestToolInput } from "@/components/mcp/test-tool-dialog";
import type { McpCallResult } from "@/lib/mcp/types";
import type { McpConnectionDetail } from "@/lib/mcp/types";

export function ToolTable({
  tools,
  onSetActive,
  onTest,
}: {
  tools: McpConnectionDetail["tools"];
  onSetActive?: (toolId: string, active: boolean) => Promise<void>;
  onTest: (input: TestToolInput) => Promise<McpCallResult>;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Tool discovery</CardTitle>
        <CardDescription>
          Tool dari revisi discovery terbaru. Schema ditampilkan sebagai JSON terformat dan selalu
          di-escape.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {tools.length ? (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Tool</TableHead>
                <TableHead>Nama kualifikasi</TableHead>
                <TableHead>Schema input</TableHead>
                <TableHead>Aktif</TableHead>
                <TableHead>Pengujian</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {tools.map((tool) => (
                <TableRow key={tool.id}>
                  <TableCell className="align-top">
                    <strong>{tool.name}</strong>
                    <p className="max-w-72 whitespace-normal text-muted-foreground">
                      {tool.description || "Tanpa deskripsi"}
                    </p>
                  </TableCell>
                  <TableCell className="align-top font-mono text-xs">
                    {tool.qualifiedName}
                  </TableCell>
                  <TableCell className="align-top">
                    <pre
                      aria-label={`Schema input ${tool.name}`}
                      className="max-h-80 max-w-xl overflow-auto whitespace-pre text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      tabIndex={0}
                    >
                      {JSON.stringify(tool.inputSchema, null, 2)}
                    </pre>
                  </TableCell>
                  <TableCell className="align-top">
                    {onSetActive ? (
                      <ActiveSwitch
                        toolId={tool.id}
                        active={tool.active}
                        onSetActive={onSetActive}
                      />
                    ) : (
                      <span>{tool.active ? "Ya" : "Tidak"}</span>
                    )}
                  </TableCell>
                  <TableCell className="align-top">
                    <TestToolDialog
                      tool={{ id: tool.id, name: tool.name, inputSchema: tool.inputSchema }}
                      onTest={onTest}
                    />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        ) : (
          <p className="text-muted-foreground">Belum ada tool aktif.</p>
        )}
      </CardContent>
    </Card>
  );
}

function ActiveSwitch({
  toolId,
  active,
  onSetActive,
}: {
  toolId: string;
  active: boolean;
  onSetActive: (toolId: string, active: boolean) => Promise<void>;
}) {
  const [pending, startTransition] = useTransition();
  return (
    <Switch
      checked={active}
      disabled={pending}
      onCheckedChange={(checked) => {
        startTransition(async () => {
          await onSetActive(toolId, checked);
        });
      }}
    />
  );
}
