"use client";

import { AlertCircleIcon, RefreshCcw, ServerIcon } from "lucide-react";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { ResourceOwnerLabel } from "@/components/admin/resource-owner-label";
import type { McpReferenceConnection } from "@/lib/skills/mcp-reference";

const healthBadge = {
  healthy: { label: "Sehat", variant: "default" as const },
  unhealthy: { label: "Bermasalah", variant: "destructive" as const },
  unknown: { label: "Tidak diketahui", variant: "outline" as const },
};

function formatSchema(schema: Record<string, unknown>): string {
  try {
    return JSON.stringify(schema, null, 2);
  } catch {
    return String(schema);
  }
}

function ConnectionsList({
  connections,
}: {
  connections: McpReferenceConnection[];
}) {
  if (connections.length === 0) {
    return (
      <p className="text-xs text-muted-foreground py-2 text-center">
        Tidak ada koneksi MCP.
      </p>
    );
  }

  return (
    <Accordion
      defaultValue={connections.map((c) => c.id)}
    >
      {connections.map((conn) => (
        <AccordionItem key={conn.id} value={conn.id}>
          <AccordionTrigger className="text-xs">
            <div className="flex items-center gap-2 min-w-0">
              <span className="truncate">{conn.name}</span>
              <Badge variant="outline" className="shrink-0">
                <ResourceOwnerLabel owner={conn.owner} />
              </Badge>
              <Badge variant={healthBadge[conn.health].variant} className="shrink-0">
                {healthBadge[conn.health].label}
              </Badge>
            </div>
          </AccordionTrigger>
          <AccordionContent>
            {conn.tools.length === 0 ? (
              <p className="text-xs text-muted-foreground">Tidak ada alat.</p>
            ) : (
              <ul className="flex flex-col gap-2">
                {conn.tools.map((tool) => (
                  <li key={tool.id} className="rounded border border-border p-2">
                    <p className="text-xs font-medium">{tool.name}</p>
                    {tool.description ? (
                      <p className="text-xs text-muted-foreground mt-0.5">
                        {tool.description}
                      </p>
                    ) : null}
                    <pre className="mt-1 rounded bg-muted p-1.5 text-[10px] leading-tight overflow-x-auto">
                      {formatSchema(tool.inputSchema)}
                    </pre>
                  </li>
                ))}
              </ul>
            )}
          </AccordionContent>
        </AccordionItem>
      ))}
    </Accordion>
  );
}

function PanelContent({
  connections,
  error,
  onRefresh,
  pending,
}: {
  connections: McpReferenceConnection[];
  error: string | null;
  onRefresh: () => void;
  pending: boolean;
}) {
  return (
    <div className="flex flex-col gap-2">
      {error ? (
        <Alert variant="destructive">
          <AlertCircleIcon />
          <AlertTitle>Gagal memuat</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onRefresh}
            disabled={pending}
            className="mt-2"
          >
            <RefreshCcw className={`h-3 w-3 ${pending ? "animate-spin" : ""}`} />
            Coba lagi
          </Button>
        </Alert>
      ) : null}

      <ConnectionsList connections={connections} />
    </div>
  );
}

export function McpReferencePanel({
  initialConnections,
  onRefresh,
  error = null,
  pending = false,
}: {
  initialConnections: McpReferenceConnection[];
  onRefresh: () => void;
  error?: string | null;
  pending?: boolean;
}) {
  const header = (
    <div className="flex items-center gap-2">
      <ServerIcon className="h-4 w-4" />
      <span className="text-sm font-medium">Referensi MCP</span>
      {initialConnections.length > 0 ? (
        <span className="text-xs text-muted-foreground">
          ({initialConnections.length})
        </span>
      ) : null}
    </div>
  );

  return (
    <>
      <div className="hidden md:block rounded-lg border border-border p-3">
        {header}
        <PanelContent
          connections={initialConnections}
          error={error}
          onRefresh={onRefresh}
          pending={pending}
        />
      </div>

      <div className="md:hidden">
        <Sheet>
          <SheetTrigger render={<Button variant="outline" size="sm" className="w-full" />}>
            {header}
          </SheetTrigger>
          <SheetContent side="right">
            <SheetHeader>
              <SheetTitle>Referensi MCP</SheetTitle>
            </SheetHeader>
            <div className="p-4">
              <PanelContent
                connections={initialConnections}
                error={error}
                onRefresh={onRefresh}
                pending={pending}
              />
            </div>
          </SheetContent>
        </Sheet>
      </div>
    </>
  );
}
