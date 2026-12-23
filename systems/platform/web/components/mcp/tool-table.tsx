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
import {
  TestToolDialog,
  type TestToolInput,
  type ToolTestOutcome,
} from "@/components/mcp/test-tool-dialog";
import type { McpConnectionDetail } from "@/lib/mcp/types";
import { t } from "@/lib/i18n";

export function ToolTable({
  tools,
  connectionId,
  onSetActive,
  onTest,
}: {
  tools: McpConnectionDetail["tools"];
  connectionId: string;
  onSetActive?: ((toolId: string, active: boolean) => Promise<void>) | undefined;
  onTest: (input: TestToolInput) => Promise<ToolTestOutcome>;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("ui.tool-discovery.cc6c48ff")}</CardTitle>
        <CardDescription>{t("ui.tool-dari-revisi-discovery-terba.15f0ca9f")}</CardDescription>
      </CardHeader>
      <CardContent>
        {tools.length ? (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("ui.tool.9a830c71")}</TableHead>
                <TableHead>{t("ui.nama-kualifikasi.4dcc1bdf")}</TableHead>
                <TableHead>{t("ui.schema-input.7eaf2708")}</TableHead>
                <TableHead>{t("ui.aktif.89f29d42")}</TableHead>
                <TableHead>{t("ui.pengujian.69d09ba8")}</TableHead>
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
                        toolName={tool.name}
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
                      connectionId={connectionId}
                      active={tool.active}
                      onTest={onTest}
                    />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        ) : (
          <p className="text-muted-foreground">{t("ui.belum-ada-tool-aktif.119c2b95")}</p>
        )}
      </CardContent>
    </Card>
  );
}

function ActiveSwitch({
  toolId,
  toolName,
  active,
  onSetActive,
}: {
  toolId: string;
  toolName: string;
  active: boolean;
  onSetActive: (toolId: string, active: boolean) => Promise<void>;
}) {
  const [pending, startTransition] = useTransition();
  return (
    <Switch
      checked={active}
      aria-label={`Aktifkan ${toolName}`}
      disabled={pending}
      onCheckedChange={(checked) => {
        startTransition(async () => {
          await onSetActive(toolId, checked);
        });
      }}
    />
  );
}
